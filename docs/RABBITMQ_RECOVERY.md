# RabbitMQ recovery on Docker local

`npm run docker:up` starts the full local app with the three-node overlay. The overlay adds three independent volumes, waits for all members on initial provisioning, then exposes a single AMQP endpoint through HAProxy. One failed node can be tolerated. A host failure stops all three.

Follow the queue cutover steps below before starting the full stack if the original single-node broker has messages to keep. To rehearse a failure separately, run RabbitMQ by itself in another project and use different host ports.

```powershell
$env:NEXHIRE_CLUSTER_AMQP_PORT = '35672'
$env:NEXHIRE_CLUSTER_MANAGEMENT_PORT = '35673'
docker compose -p nexhire-outbox-check -f docker-compose.yml -f compose.rabbitmq-cluster.yml up -d rabbitmq
docker compose -p nexhire-outbox-check -f docker-compose.yml -f compose.rabbitmq-cluster.yml exec rabbitmq-1 rabbitmq-diagnostics -q cluster_status
```

The local application uses `rabbitmq:5672` through HAProxy. Use a dedicated local database and test SMTP/AI providers for outage rehearsals. Check that each application queue has three quorum members before testing failover. Running only `docker-compose.yml` still selects the single-node broker.

## Observe a failure and recovery

1. Resolve the current leader for the queue under test. Stop that node in the isolated project and observe the election, client reconnection, and continued publication. Check the delivery and the business result.
2. Stop a second node. Submit business operations while PostgreSQL remains available. Inspect active `domain_event_outbox` entries in the owning databases and unpublished Matching results. Collect any synchronous API errors separately.
3. Restore a node and confirm the pending events are published. Verify the consumer result for each expected subscriber. The same AMQP message ID can be delivered more than once. Check counters, notifications and parse tasks by their identities.
4. For a complete outage, start all three existing nodes with their original volumes in one operation. Wait for cluster readiness before measuring delivery latency, then verify that the API stayed available and the pending work completed without restarting the application. Launch the nodes together so peers can complete startup and form a majority. See the [RabbitMQ clustering guide](https://www.rabbitmq.com/docs/clustering#restarting-cluster-nodes).
5. Restore all fixture nodes after a partial outage. Monitor Outbox logs even when the RabbitMQ Management API is unreachable. The relay logs the count and age of pending entries once the oldest exceeds one minute.

## Queue and rollback procedure

Inventory exchanges, queues, bindings, retry queues, dead letters and consumers from the old broker before cutover. Keep old volumes attached to the old broker. Quorum queues on the new broker may use the same names because the brokers are separate. Do not redeclare a populated classic queue as quorum in place.

Pause event-producing traffic and scheduled producers during cutover. Let the old consumer chain finish and inspect `ready`, `unacked`, the legacy `.retry` queues, and outbox backlog. Keep old DLQs available for per-subscriber review. Reconcile or transfer each remaining queue before switching. After activating the new topology, verify every expected binding, smoke-test the API, then resume writes.

Before writes resume, switch clients back to the old broker if a check fails. After the new broker has accepted live traffic, pause writes and reconcile its queued and in-flight deliveries before switching back. Keep additive DB migrations in place during an application rollback. Dropping an Outbox table with pending events prevents their recovery.

## Handling a failed delivery

- Inspect routing key, message ID, original queue and failure reason. Keep email tokens and CV payloads out of logs and exported diagnostics.
- Correct the underlying issue, then replay to the failed subscriber's redelivery exchange with the original routing key and message ID. Replaying on the common domain exchange would redeliver to other subscribers.
- Auth email events have a deadline and use an encrypted payload at rest. Give pending verification/reset events time to expire or drain before rotating the Auth refresh signing secret used to derive the payload protection key. A sent or expired Auth email payload is cleared from the Outbox. SMTP may still accept a message just before the consumer crashes, in which case the send can be repeated.
- Reconcile consumer outcomes separately from publication. A publisher confirm records broker acceptance. Multiple subscribers, downstream HTTP calls and provider side effects have their own completion criteria.
- Posting, approval and republishing read the current company permission from Company Service. Job search still uses its event projection, which can lag. If Company Service itself is unavailable, these permission checks fail closed.
