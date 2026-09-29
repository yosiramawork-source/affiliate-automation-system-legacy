import type { ApplicationDatabase } from "./database/application-transaction.js";
import type { WorkItemConfig } from "../config/runtime.js";
import {
  createAccount,
  transitionAccountStatus,
  updateAccountConfiguration
} from "./operations/account-commands.js";
import { createOffer, createProduct } from "./operations/catalog-commands.js";
import { createContentUnit, createContentVersion } from "./operations/content-commands.js";
import {
  createContentPackage,
  recordProducedContent
} from "./operations/content-package-commands.js";
import { reviewContentForPublishing } from "./operations/content-publish-policy-commands.js";
import {
  confirmAssistedPublication,
  createAssistedPublication,
  reconcileAssistedPublication
} from "./operations/assisted-publication-commands.js";
import {
  createPublication,
  transitionPublicationCommand
} from "./operations/publication-commands.js";
import { recordPerformanceObservation } from "./operations/performance-commands.js";
import { importManualPerformance } from "./operations/manual-performance-import-commands.js";
import {
  createDerivedRatioMetric,
  createDescriptivePattern,
  createDescriptiveRecommendation,
  createHypothesis,
  reviewLearningRecommendation
} from "./operations/learning-commands.js";
import { recordResearchObservation } from "./operations/research-commands.js";
import {
  createSelectionDecision,
  evaluateSelectionCandidate,
  transitionSelectionDecision
} from "./operations/selection-commands.js";
import {
  completeWorkItem,
  defaultWorkItemRetryPolicy,
  failWorkItem,
  leaseWorkItem
} from "./operations/work-item-lifecycle.js";
import {
  claimNextWorkItem,
  reclaimExpiredWorkItems,
  type WorkItemDispatchPolicy
} from "./workflow/work-item-dispatch.js";

export interface ApplicationCommandOptions {
  workItems?: WorkItemConfig;
}

export function createApplicationCommands(
  database: ApplicationDatabase,
  options: ApplicationCommandOptions = {}
) {
  const workItemPolicy: WorkItemConfig = options.workItems ?? {
    leaseDurationSeconds: 300,
    maxAttempts: defaultWorkItemRetryPolicy.maxAttempts,
    reclaimBatchSize: 25,
    retryBaseDelaySeconds: defaultWorkItemRetryPolicy.retryBaseDelaySeconds,
    retryMaxDelaySeconds: defaultWorkItemRetryPolicy.retryMaxDelaySeconds
  };
  const dispatchPolicy: WorkItemDispatchPolicy = workItemPolicy;

  return {
    account: {
      create: (input: Parameters<typeof createAccount>[1]) => createAccount(database, input),
      transitionStatus: (input: Parameters<typeof transitionAccountStatus>[1]) =>
        transitionAccountStatus(database, input),
      updateConfiguration: (input: Parameters<typeof updateAccountConfiguration>[1]) =>
        updateAccountConfiguration(database, input)
    },
    catalog: {
      createOffer: (input: Parameters<typeof createOffer>[1]) => createOffer(database, input),
      createProduct: (input: Parameters<typeof createProduct>[1]) =>
        createProduct(database, input)
    },
    content: {
      createPackage: (input: Parameters<typeof createContentPackage>[1]) =>
        createContentPackage(database, input),
      createUnit: (input: Parameters<typeof createContentUnit>[1]) =>
        createContentUnit(database, input),
      createVersion: (input: Parameters<typeof createContentVersion>[1]) =>
        createContentVersion(database, input),
      reviewForPublishing: (input: Parameters<typeof reviewContentForPublishing>[1]) =>
        reviewContentForPublishing(database, input),
      recordProduction: (input: Parameters<typeof recordProducedContent>[1]) =>
        recordProducedContent(database, input)
    },
    performance: {
      importManual: (input: Parameters<typeof importManualPerformance>[1]) =>
        importManualPerformance(database, input),
      record: (input: Parameters<typeof recordPerformanceObservation>[1]) =>
        recordPerformanceObservation(database, input)
    },
    learning: {
      createDerivedRatio: (input: Parameters<typeof createDerivedRatioMetric>[1]) =>
        createDerivedRatioMetric(database, input),
      createPattern: (input: Parameters<typeof createDescriptivePattern>[1]) =>
        createDescriptivePattern(database, input),
      createRecommendation: (input: Parameters<typeof createDescriptiveRecommendation>[1]) =>
        createDescriptiveRecommendation(database, input),
      createHypothesis: (input: Parameters<typeof createHypothesis>[1]) =>
        createHypothesis(database, input),
      reviewRecommendation: (input: Parameters<typeof reviewLearningRecommendation>[1]) =>
        reviewLearningRecommendation(database, input)
    },
    publication: {
      confirmAssisted: (input: Parameters<typeof confirmAssistedPublication>[1]) =>
        confirmAssistedPublication(database, input),
      create: (input: Parameters<typeof createPublication>[1]) => createPublication(database, input),
      createAssisted: (input: Parameters<typeof createAssistedPublication>[1]) =>
        createAssistedPublication(database, input),
      reconcileAssisted: (input: Parameters<typeof reconcileAssistedPublication>[1]) =>
        reconcileAssistedPublication(database, input),
      transition: (input: Parameters<typeof transitionPublicationCommand>[1]) =>
        transitionPublicationCommand(database, input)
    },
    research: {
      recordObservation: (input: Parameters<typeof recordResearchObservation>[1]) =>
        recordResearchObservation(database, input)
    },
    selection: {
      create: (input: Parameters<typeof createSelectionDecision>[1]) =>
        createSelectionDecision(database, input),
      evaluateCandidate: (input: Parameters<typeof evaluateSelectionCandidate>[1]) =>
        evaluateSelectionCandidate(database, input),
      transition: (input: Parameters<typeof transitionSelectionDecision>[1]) =>
        transitionSelectionDecision(database, input)
    },
    workItem: {
      claimNext: (
        context: Parameters<typeof claimNextWorkItem>[1],
        consumerOrOperation?: Parameters<typeof claimNextWorkItem>[3]
      ) => claimNextWorkItem(database, context, dispatchPolicy, consumerOrOperation),
      complete: (input: Parameters<typeof completeWorkItem>[1]) => completeWorkItem(database, input),
      fail: (input: Parameters<typeof failWorkItem>[1]) =>
        failWorkItem(database, input, workItemPolicy),
      lease: (input: Parameters<typeof leaseWorkItem>[1]) => leaseWorkItem(database, input),
      reclaimExpired: (context: Parameters<typeof reclaimExpiredWorkItems>[1]) =>
        reclaimExpiredWorkItems(database, context, dispatchPolicy)
    }
  };
}

export type ApplicationCommands = ReturnType<typeof createApplicationCommands>;
