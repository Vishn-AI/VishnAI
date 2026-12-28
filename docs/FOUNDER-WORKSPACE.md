# Vishn Founder Workspace

## Live application

Open:

https://vishn-learning-runtime.dhairytopia.workers.dev/operator

On Windows, open the URL in Microsoft Edge, select **Settings and more → Apps → Install this site as an app**. The installed app opens in its own window. Its shell can be cached; conversation, research and approvals still require an internet connection.

## Private access

The workspace uses the existing Cloudflare secret binding `VISHN_LEARNING_ADMIN_TOKEN`. Enter the configured token in the Private access panel. The UI stores it in the current browser tab's session storage only. Never commit it to this repository or paste it into a public issue.

## Connected systems

- `vishn-learning-runtime`: founder conversation, learning sessions, manual teacher lesson intake, research-job approvals and the 15-minute scheduled learning/research tick.
- `vishn-core-runtime`: persistent research state, hourly registered experiment cycle, research gaps and Crossref literature metadata.
- Existing Durable Object SQLite storage is retained. The founder conversation uses the same Learning Kernel Durable Object.

## Current operational boundaries

- Founder conversation is persisted and evidence-grounded. It reuses the existing native dialogue engine; it is not a general-purpose LLM.
- Research-job execution is restricted to the registered VISHN-R001 temporal-verification runner. Creating a job does not make an arbitrary research question executable.
- The core research runtime executes registered synthetic computational experiments. Repeated successful runs are not proof of general intelligence or external-world validity.
- Literature ingestion retrieves bibliographic metadata. It does not yet review full texts or verify claims in papers.
- Teacher distillation accepts structured lessons for independent evaluation. External teacher credentials are not configured in the Worker; manual intake remains available. Teacher proposals are untrusted and cannot directly change production inference.
- Production runtime remains isolated from candidate skill updates.

## Deployment verification

The Worker was deployed through the Cloudflare API with the existing Durable Object binding, existing admin-token secret preserved, and a service binding to `vishn-core-runtime`. Verify the current deployment and bindings in the Cloudflare dashboard before changing infrastructure.
