import type { ApplicationDatabase } from "./database/application-transaction.js";
import { createAccount } from "./operations/account-commands.js";
import { createOffer, createProduct } from "./operations/catalog-commands.js";
import { createContentUnit, createContentVersion } from "./operations/content-commands.js";
import {
  createPublication,
  transitionPublicationCommand
} from "./operations/publication-commands.js";
import { recordPerformanceObservation } from "./operations/performance-commands.js";
import { createSelectionDecision } from "./operations/selection-commands.js";
import { completeWorkItem, failWorkItem, leaseWorkItem } from "./operations/work-item-lifecycle.js";

export function createApplicationCommands(database: ApplicationDatabase) {
  return {
    account: {
      create: (input: Parameters<typeof createAccount>[1]) => createAccount(database, input)
    },
    catalog: {
      createOffer: (input: Parameters<typeof createOffer>[1]) => createOffer(database, input),
      createProduct: (input: Parameters<typeof createProduct>[1]) =>
        createProduct(database, input)
    },
    content: {
      createUnit: (input: Parameters<typeof createContentUnit>[1]) =>
        createContentUnit(database, input),
      createVersion: (input: Parameters<typeof createContentVersion>[1]) =>
        createContentVersion(database, input)
    },
    performance: {
      record: (input: Parameters<typeof recordPerformanceObservation>[1]) =>
        recordPerformanceObservation(database, input)
    },
    publication: {
      create: (input: Parameters<typeof createPublication>[1]) => createPublication(database, input),
      transition: (input: Parameters<typeof transitionPublicationCommand>[1]) =>
        transitionPublicationCommand(database, input)
    },
    selection: {
      create: (input: Parameters<typeof createSelectionDecision>[1]) =>
        createSelectionDecision(database, input)
    },
    workItem: {
      complete: (input: Parameters<typeof completeWorkItem>[1]) => completeWorkItem(database, input),
      fail: (input: Parameters<typeof failWorkItem>[1]) => failWorkItem(database, input),
      lease: (input: Parameters<typeof leaseWorkItem>[1]) => leaseWorkItem(database, input)
    }
  };
}

export type ApplicationCommands = ReturnType<typeof createApplicationCommands>;
