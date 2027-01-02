# System design

Why OrchestAI is built the way it is. [ARCHITECTURE.md](ARCHITECTURE.md) describes the parts and how they work.

## What it has to do

1. Never do something sensitive before a person allowed it.
2. Survive a crash in the middle of a run without losing or repeating work.
3. Keep the data of each workspace apart.
4. Work with several AI providers, and with a free one by default.
5. Run on one small server with two standard services: PostgreSQL and RabbitMQ.

## Decisions

| Decision | Reason | Price |
| --- | --- | --- |
| The database is the only truth. A queue message holds just a run ID | A lost or repeated message cannot change the result | One database read per step |
| A run is a list of saved steps. Each job does what is possible now, then ends | A run that waits two days for an approval uses no memory and no worker | More jobs per run |
| A worker takes a run for 60 seconds and renews that every 20 seconds | Two workers never do the same run. After a crash another worker takes over | After a hard crash a run waits up to a minute |
| Team steps and workflow steps are normal runs with a parent | One set of rules for approvals, limits, logs, costs and recovery | The parent wakes up after each step |
| All tool calls pass one gateway in the worker | The rules cannot be skipped by a new kind of tool | Every new tool must describe its input, access and timeout |
| The rules are read again after an approval | A tool that was blocked in the meantime does not run | One more read |
| Tools that change something are never repeated | Sending a message twice is worse than failing | A person must check and start again |
| The lead of a team can return one result word for word | Small models drop sources when they rewrite a good text | The lead must recognise a complete result |
| Keys belong to the person who starts the run | Nobody uses another member's account by accident | Every person connects an own account, except for the shared Cloudflare account |
| Vectors are in PostgreSQL without an extension | Runs on every managed PostgreSQL | Good for up to 500 documents per workspace |
| The web app asks for news every few seconds | Works through every proxy, no open connections | Changes show up with a small delay, and there are more requests |
| The sign-in token goes in a header, not in a cookie | The API has no cross-site form problem | A script injected into the page could read it. The content policy makes it harder to send the token away, but does not stop such a script |

## When something breaks

| Failure | What happens |
| --- | --- |
| The worker is killed | Another start takes the run over after at most 60 seconds. Finished steps and tool calls are not repeated. A model call that was in progress is made again |
| The worker is killed during a tool that changes something | The run fails with a clear message, because nobody knows whether the change happened |
| RabbitMQ is down | A new task is saved as failed, an approval stays open, and both answer `503`. The worker connects again by itself |
| A model answers with an error or not at all | Next model in the list, then up to three tries |
| Two people approve at the same time | The first one counts, the second one gets `409` |
| The allowance or a limit is used up | The run stops before the next call and says why |
| A connection to a plugin or MCP server stops working | Hourly check, then a notification |

Team runs and workflow runs that lost their job are found by a check every minute.

## Limits by design

| What | Limit |
| --- | --- |
| Steps of a team plan at the same time | 3 |
| Steps of a workflow at the same time | 4 |
| Runs at the same time per worker | 3, up to 10 |
| Tokens per run | 200,000 |
| Length of one model answer | 8,192 tokens, including what the model thinks first |
| Documents per workspace | 500 |

## Measured load

`npm run test:load` on one 4-core Linux container with all programs, the database and the queue on the same machine. 20 people read without a break while the worker did 60 runs with the mock model:

- 180 reads per second, half under 10 ms, 95% under 25 ms, no errors
- 60 runs queued in 0.3 seconds and finished after 2 seconds

This says that the platform itself is not the slow part. With a real model, a run takes as long as the model: 5 to 60 seconds per call in our tests. The database was small. The test does not show how the app behaves with millions of rows.
