import { outboxEventRepo, startOutboxChangeStream } from "../database";
import { researchWorkflowQueue, sessionNamingQueue } from "../queues";
import {
  createDefaultOutboxDispatcher,
  NonRetryableOutboxEventError,
  OutboxEventDispatcher,
  type DefaultOutboxDispatcherDeps,
  type OutboxDispatcherPort,
  type OutboxEventHandler,
} from "./outbox-dispatcher.port";
import {
  OutboxRelayService,
  type OutboxChangeStreamStarter,
  type OutboxRelayRepo,
  type OutboxRelayServiceOptions,
} from "./outbox-relay.service";

export {
  createDefaultOutboxDispatcher,
  NonRetryableOutboxEventError,
  OutboxEventDispatcher,
  OutboxRelayService,
};

export type {
  DefaultOutboxDispatcherDeps,
  OutboxChangeStreamStarter,
  OutboxDispatcherPort,
  OutboxEventHandler,
  OutboxRelayRepo,
  OutboxRelayServiceOptions,
};

export const outboxDispatcher: OutboxEventDispatcher =
  createDefaultOutboxDispatcher({
    researchWorkflowQueue,
    sessionNamingQueue,
  });

export const outboxRelayService = new OutboxRelayService({
  outboxRepo: outboxEventRepo,
  dispatcher: outboxDispatcher,
  startChangeStream: startOutboxChangeStream,
  pollIntervalMs: Number(process.env.OUTBOX_POLL_INTERVAL_MS || 2000),
  batchSize: Number(process.env.OUTBOX_BATCH_SIZE || 20),
});
