import type { ApplicationCommands } from "../application-commands.js";

type SelectionInput = Parameters<ApplicationCommands["selection"]["create"]>[0];
type AccountInput = Parameters<ApplicationCommands["account"]["create"]>[0];
type ProductInput = Parameters<ApplicationCommands["catalog"]["createProduct"]>[0];
type OfferInput = Parameters<ApplicationCommands["catalog"]["createOffer"]>[0];
type ContentUnitInput = Parameters<ApplicationCommands["content"]["createUnit"]>[0];
type ContentVersionInput = Parameters<ApplicationCommands["content"]["createVersion"]>[0];
type PublicationInput = Parameters<ApplicationCommands["publication"]["create"]>[0];
type PublicationTransitionInput = Parameters<ApplicationCommands["publication"]["transition"]>[0];
type PerformanceInput = Parameters<ApplicationCommands["performance"]["record"]>[0];

export interface VerticalSliceInput {
  account: AccountInput;
  contentUnit: ContentUnitInput;
  contentVersion: ContentVersionInput;
  offer: OfferInput;
  performance: PerformanceInput;
  publication: PublicationInput;
  publicationTransitions: readonly PublicationTransitionInput[];
  product: ProductInput;
  selection: SelectionInput;
}

export async function runVerticalSlice(
  commands: Pick<
    ApplicationCommands,
    "account" | "catalog" | "content" | "performance" | "publication" | "selection"
  >,
  input: VerticalSliceInput
): Promise<void> {
  await commands.account.create(input.account);
  await commands.catalog.createProduct(input.product);
  await commands.catalog.createOffer(input.offer);
  await commands.selection.create(input.selection);
  await commands.content.createUnit(input.contentUnit);
  await commands.content.createVersion(input.contentVersion);
  await commands.publication.create(input.publication);

  for (const transition of input.publicationTransitions) {
    await commands.publication.transition(transition);
  }

  await commands.performance.record(input.performance);
}
