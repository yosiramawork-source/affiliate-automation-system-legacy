import { recordActivity } from "../audit/activity-log-writer.js";
import type { CommandContext } from "../commands/command-context.js";
import { executeIdempotentCommand } from "../commands/idempotent-command.js";
import type { ApplicationDatabase } from "../database/application-transaction.js";
import { ensureActiveAccount } from "../ownership/account-scope.js";

export interface CreateProductInput {
  context: CommandContext;
  lifecycleState: "discovered" | "enriched" | "eligible" | "ineligible" | "retired";
  name: string;
  productId: string;
}

export interface CreateOfferInput {
  context: CommandContext;
  externalOfferId?: string;
  lifecycleState:
    | "discovered"
    | "validation_pending"
    | "active"
    | "paused"
    | "expired"
    | "rejected"
    | "unknown";
  merchantOrProgram: string;
  offerId: string;
  productId: string;
}

export async function createProduct(database: ApplicationDatabase, input: CreateProductInput) {
  return executeIdempotentCommand(database, {
    aggregateId: input.productId,
    aggregateType: "product",
    context: input.context,
    operationName: "product.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO product (product_id, name, lifecycle_state) VALUES ($1, $2, $3)",
        [input.productId, input.name, input.lifecycleState]
      );
      await recordActivity(transaction, input.context, {
        activityType: "product.created",
        aggregateId: input.productId,
        aggregateType: "product",
        stateTo: input.lifecycleState
      });
    }
  });
}

export async function createOffer(database: ApplicationDatabase, input: CreateOfferInput) {
  return executeIdempotentCommand(database, {
    aggregateId: input.offerId,
    aggregateType: "offer",
    context: input.context,
    operationName: "offer.create",
    payload: input,
    operation: async (transaction) => {
      await ensureActiveAccount(transaction, input.context.accountId);
      await transaction.query(
        "INSERT INTO offer (" +
          "offer_id, product_id, merchant_or_program, external_offer_id, lifecycle_state" +
          ") VALUES ($1, $2, $3, $4, $5)",
        [
          input.offerId,
          input.productId,
          input.merchantOrProgram,
          input.externalOfferId ?? null,
          input.lifecycleState
        ]
      );
      await recordActivity(transaction, input.context, {
        activityType: "offer.created",
        aggregateId: input.offerId,
        aggregateType: "offer",
        inputReference: { product_id: input.productId, merchant_or_program: input.merchantOrProgram },
        stateTo: input.lifecycleState
      });
    }
  });
}
