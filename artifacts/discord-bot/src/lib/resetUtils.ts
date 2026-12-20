
import type { Guild } from "discord.js";
import { unb } from "./unbelievaboat";
import { logger } from "./logger";

const LEADERBOARD_PAGE_SIZE = 1000;
const INVENTORY_PAGE_SIZE = 100;
const MAX_VERIFICATION_PASSES = 3;
const RETRY_ATTEMPTS = 3;

export const LUCKYBOX_ITEM_IDS = [
  "1545211721772305804",
  "1548866970819101248",
  "1461518959055602890",
  "1461563297299040148",
] as const;

export interface ResetResult {
  success: boolean;
  scanned: number;
  affected: number;
  failed: number;
  errors: string[];
}

export interface CasinoResetResult extends ResetResult {
  reset: number;
}

export interface InventoryResetResult extends ResetResult {
  totalRemoved: number;
}

interface LeaderboardUser {
  user_id?: string;
  id?: string;
}

interface LeaderboardPage {
  users?: LeaderboardUser[];
  totalPages?: number;
}

interface InventoryItem {
  itemId?: string;
  item_id?: string;
  id?: string;
  quantity?: number;
}

interface InventoryPage {
  items?: InventoryItem[];
  totalPages?: number;
}

function errorMessage(error: unknown): string {
  return error instanceof Error
    ? error.message
    : String(error);
}

async function withRetry<T>(
  operation: () => Promise<T>,
  label: string,
): Promise<T> {
  let lastError: unknown;

  for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;

      logger.warn(
        {
          attempt,
          maxAttempts: RETRY_ATTEMPTS,
          label,
          error,
        },
        "UnbelievaBoat request failed.",
      );

      if (attempt < RETRY_ATTEMPTS) {
        await new Promise((resolve) =>
          setTimeout(resolve, 1000 * attempt),
        );
      }
    }
  }

  throw lastError;
}

function extractUserId(user: LeaderboardUser): string | null {
  const id = user.user_id ?? user.id;

  return typeof id === "string" && /^\d{15,22}$/.test(id)
    ? id
    : null;
}

/**
 * Obtiene TODOS los usuarios del leaderboard.
 * No se limita a los primeros 100 o 1000.
 */
async function getAllLeaderboardUsers(
  guildId: string,
): Promise<Set<string>> {
  const userIds = new Set<string>();

  const firstPage = await withRetry(
    () =>
      unb.getGuildLeaderboard(guildId, {
        page: 1,
        limit: LEADERBOARD_PAGE_SIZE,
      }),
    "leaderboard-page-1",
  ) as unknown as LeaderboardPage;

  if (!Array.isArray(firstPage?.users)) {
    throw new Error(
      "La API devolvió una respuesta inválida del leaderboard.",
    );
  }

  const totalPages = Number(firstPage.totalPages);

  if (!Number.isInteger(totalPages) || totalPages < 1) {
    if (firstPage.users.length === 0) {
      return userIds;
    }

    throw new Error(
      "No se pudo determinar la cantidad de páginas del leaderboard.",
    );
  }

  for (const user of firstPage.users) {
    const id = extractUserId(user);
    if (id) userIds.add(id);
  }

  for (let page = 2; page <= totalPages; page++) {
    const result = await withRetry(
      () =>
        unb.getGuildLeaderboard(guildId, {
          page,
          limit: LEADERBOARD_PAGE_SIZE,
        }),
      `leaderboard-page-${page}`,
    ) as unknown as LeaderboardPage;

    if (!Array.isArray(result?.users)) {
      throw new Error(
        `Respuesta inválida en la página ${page} del leaderboard.`,
      );
    }

    for (const user of result.users) {
      const id = extractUserId(user);
      if (id) userIds.add(id);
    }
  }

  return userIds;
}

/**
 * Une los miembros actuales de Discord con las cuentas
 * registradas en la economía de UnbelievaBoat.
 *
 * Así también se incluyen miembros que todavía no
 * aparecen en el leaderboard.
 */
export async function collectGuildUserIds(
  guild: Guild,
): Promise<string[]> {
  const memberIds = new Set<string>();

  const members = await guild.members.fetch();

  for (const member of members.values()) {
    if (!member.user.bot) {
      memberIds.add(member.id);
    }
  }

  const leaderboardIds = await getAllLeaderboardUsers(
    guild.id,
  );

  for (const id of leaderboardIds) {
    memberIds.add(id);
  }

  return [...memberIds];
}

/**
 * Obtiene todas las páginas del inventario de un usuario.
 */
async function getAllInventoryItems(
  guildId: string,
  userId: string,
): Promise<InventoryItem[]> {
  const allItems: InventoryItem[] = [];

  const firstPage = await withRetry(
    () =>
      unb.getInventoryItems(guildId, userId, {
        page: 1,
        limit: INVENTORY_PAGE_SIZE,
      }),
    `inventory-${userId}-page-1`,
  ) as unknown as InventoryPage;

  if (!Array.isArray(firstPage?.items)) {
    throw new Error(
      `Inventario inválido para el usuario ${userId}.`,
    );
  }

  const totalPages = Number(firstPage.totalPages);

  if (!Number.isInteger(totalPages) || totalPages < 1) {
    if (firstPage.items.length === 0) {
      return allItems;
    }

    throw new Error(
      `No se pudo determinar la paginación del inventario de ${userId}.`,
    );
  }

  allItems.push(...firstPage.items);

  for (let page = 2; page <= totalPages; page++) {
    const result = await withRetry(
      () =>
        unb.getInventoryItems(guildId, userId, {
          page,
          limit: INVENTORY_PAGE_SIZE,
        }),
      `inventory-${userId}-page-${page}`,
    ) as unknown as InventoryPage;

    if (!Array.isArray(result?.items)) {
      throw new Error(
        `Página ${page} inválida en el inventario de ${userId}.`,
      );
    }

    allItems.push(...result.items);
  }

  return allItems;
}

function getItemId(item: InventoryItem): string {
  return String(
    item.itemId ?? item.item_id ?? item.id ?? "",
  );
}

function getQuantity(item: InventoryItem): number {
  const quantity = Number(item.quantity ?? 0);

  return Number.isSafeInteger(quantity) && quantity > 0
    ? quantity
    : 0;
}

/**
 * RESET COMPLETO DEL CASINO.
 */
export async function resetCasino(
  guild: Guild,
  userIds: string[],
): Promise<CasinoResetResult> {
  let scanned = 0;
  let affected = 0;
  let reset = 0;

  const errors: string[] = [];

  for (const userId of userIds) {
    scanned++;

    try {
      const previousBalance = await withRetry(
        () => unb.getUserBalance(guild.id, userId),
        `casino-read-${userId}`,
      );

      const hadMoney =
        Number(previousBalance.cash) !== 0 ||
        Number(previousBalance.bank) !== 0;

      await withRetry(
        () =>
          unb.setUserBalance(
            guild.id,
            userId,
            { cash: 0, bank: 0 },
            "Administrative casino reset",
          ),
        `casino-reset-${userId}`,
      );

      const verifiedBalance = await withRetry(
        () => unb.getUserBalance(guild.id, userId),
        `casino-verify-${userId}`,
      );

      if (
        Number(verifiedBalance.cash) !== 0 ||
        Number(verifiedBalance.bank) !== 0
      ) {
        throw new Error(
          "La verificación detectó un saldo distinto de cero.",
        );
      }

      reset++;

      if (hadMoney) {
        affected++;
      }
    } catch (error) {
      errors.push(
        `${userId}: ${errorMessage(error)}`,
      );

      logger.error(
        { error, guildId: guild.id, userId },
        "Casino reset failed for user.",
      );
    }
  }

  return {
    success: errors.length === 0 && reset === scanned,
    scanned,
    affected,
    reset,
    failed: errors.length,
    errors: errors.slice(0, 15),
  };
}

/**
 * RESET DE MR LUCKY.
 * Elimina las cuatro categorías configuradas,
 * no los objetos normales del inventario.
 */
export async function resetInventory(
  guild: Guild,
  userIds: string[],
): Promise<InventoryResetResult> {
  let scanned = 0;
  let affected = 0;
  let totalRemoved = 0;

  const errors: string[] = [];

  const luckyIds = new Set<string>(LUCKYBOX_ITEM_IDS);

  for (const userId of userIds) {
    scanned++;

    try {
      let userRemoved = 0;

      // Varias pasadas permiten detectar elementos
      // que hayan quedado después de una operación.
      for (
        let pass = 1;
        pass <= MAX_VERIFICATION_PASSES;
        pass++
      ) {
        const items = await getAllInventoryItems(
          guild.id,
          userId,
        );

        const luckyItems = new Map<string, number>();

        for (const item of items) {
          const itemId = getItemId(item);
          const quantity = getQuantity(item);

          if (
            luckyIds.has(itemId) &&
            quantity > 0
          ) {
            luckyItems.set(
              itemId,
              (luckyItems.get(itemId) ?? 0) + quantity,
            );
          }
        }

        if (luckyItems.size === 0) {
          break;
        }

        for (const [itemId, quantity] of luckyItems) {
          try {
            await unb.removeInventoryItem(
              guild.id,
              userId,
              itemId,
              quantity,
            );

            userRemoved += quantity;
          } catch (error) {
            logger.warn(
              { error, userId, itemId, quantity, pass },
              "Could not remove a Luckybox. Will verify again.",
            );
          }
        }
      }

      // Verificación final independiente.
      const finalItems = await getAllInventoryItems(
        guild.id,
        userId,
      );

      const remaining = finalItems.filter((item) => {
        const itemId = getItemId(item);
        return (
          luckyIds.has(itemId) &&
          getQuantity(item) > 0
        );
      });

      if (remaining.length > 0) {
        const description = remaining
          .map(
            (item) =>
              `${getItemId(item)} x${getQuantity(item)}`,
          )
          .join(", ");

        throw new Error(
          `Todavía quedan Luckyboxes: ${description}`,
        );
      }

      if (userRemoved > 0) {
        affected++;
        totalRemoved += userRemoved;
      }
    } catch (error) {
      errors.push(
        `${userId}: ${errorMessage(error)}`,
      );

      logger.error(
        { error, guildId: guild.id, userId },
        "Inventory reset failed for user.",
      );
    }
  }

  return {
    success: errors.length === 0,
    scanned,
    affected,
    totalRemoved,
    failed: errors.length,
    errors: errors.slice(0, 15),
  };
}
