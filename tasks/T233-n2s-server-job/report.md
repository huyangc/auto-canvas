# T233 report — round 1

## Summary

Signed-in editors can submit, poll and cancel private Netlist2schematic jobs in all three server identity modes. The worker shares a 300-second budget across the selected Documents and replays each result on the posted Document before returning its edits. A real RC run returned 17 edits in one transaction and preserved the electrical graph.

## Steps

| Step | Status | Notes                                                                                                                                                                                                                         |
| ---- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Done   | The bridge combines layout edits, draft membership joins and marker seating, then verifies source identity, revision, instance state, pin geometry, electrical graphs, routing, visible supplies and the portable round-trip. |
| 2    | Done   | The child validates the in-memory model, saves the source, apportions time by remaining Documents and publishes atomic progress, verified cell artifacts and ordered results. A refused cell carries a diagnostic.            |
| 3    | Done   | The manager owns the queue, per-user access and limits, leases, process termination, finished views and directory retention. Startup resolves the workspace bridge and probes Python.                                         |
| 4    | Done   | Local, account and notebook routes expose submit, poll, cancel and health with private caching and origin checks.                                                                                                             |
| 5    | Done   | Shutdown cancels active and queued jobs and waits for the worker before ending the pool.                                                                                                                                      |
| 6    | Done   | The editor dev proxy forwards the Netlist2schematic prefix.                                                                                                                                                                   |
| 7    | Done   | Tests cover real transactions, complete and draft fixtures, partial refusal, ownership, queueing, deadlines, termination, shutdown, retention, availability and the accounts middleware.                                      |
| 8    | Done   | The server spec documents the routes, response shape, lifecycle and deployment. The server and engine READMEs point operators to the configuration and contract.                                                              |
| 9    | Done   | This report records the round's commands, HTTP response and process checks.                                                                                                                                                   |

## Review findings addressed

Round 1 had no prior review.

## Acceptance results

Commands ran from the task worktree. In the following transcript, `PY` is `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`. Database-backed tests used lane 2, including the full local suite.

```text
pnpm --filter "@icm/server^..." build
  0 — built workspace prerequisites for the new checkout.
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build
  0 — built the bridge, server, migrations and headless bundle.
pnpm vitest run packages/netlist2schematic-bridge apps/server/src/netlist2schematic-jobs.test.ts
  0 — 94 tests passed in 12 files.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server
  0 — 515 tests passed in 32 files.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  0 — 12 tests passed in 2 files, including mixed results and SIGTERM during a real engine run.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm engines:n2s:test
  0 — 2714 engine tests, with the two known failures/errors and 15 skips. All 21 bridge Python tests passed.
pnpm engines:vendor:check
  0 — 593 files matched vendor revision e19aad88dd342afddd5ed95529fadfbb92878389.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  0 — formatting passed, links validated in 74 files, lint reported 0 errors (4566 warnings), both Knip passes and typecheck completed. Knip emitted an informational tag hint for sourceProject.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  0 — 10585 tests passed, 7 skipped, across 928 passing and 2 skipped files.
AUTO_CANVAS_N2S_PYTHON="$PY" node /tmp/t233-r1-live.mjs
  0 — authenticated real-server run, electrical replay, DELETE, lease and unavailable-mode checks.
```

The engine suite reported its two allowlisted cases, `test_actual_data14_chain_and_data15_shared_source` and `test_legacy_bytes_remain_exact_for_both_styles`. Initial sandbox runs could not access PostgreSQL or `ps` (EPERM). Both checks ran successfully with local access. During implementation, the fixture comparison was corrected to compare the complete saved Documents through the Project codec, which canonicalizes terminal order. The final check also verifies that the editor commits only one revision.

## Investigation results

The manual check started the built accounts server on `127.0.0.1:4321` against a temporary schema in `postgresql:///auto_canvas_test_2`, registered and signed in through the API, and submitted the decoded RC fixture with a session cookie and account header.

- **Verified RC result.** Polling every two seconds observed success after 2.175 s wall time. The job reported 1.802 s execution time and 1441.478 ms for its Document. The harness applied all 17 returned edits with `executeTransaction` and the posted Project's symbol resolver. Both electrical projections were ready and `compareElectricalGraphs` returned `equal`. The saved final view matched the HTTP response.
- **Explicit cancellation.** DELETE during the Python step returned `cancelled` with `Cancelled by the editor`. From the cancellation request to a clean process check took 122 ms. Neither the Node group nor the Python group was present, and no process command contained the job directory.
- **Lease.** A 32-Document RC request allowed the worker to outlive one lease. After one GET during execution, polling stopped. At 8.481 s the view was `cancelled` with `Editor disconnected or cancelled; lease expired`. The saved stage was `cell-11-python`; the recorded groups and all processes referencing the directory were gone. The workload used distinct Document ids and netlist Cell names. A single RC job had already finished before the lease expired in the initial trial.
- **Unavailable mode.** After restarting without the interpreter setting, the signed-in health, submit, poll and cancel routes each returned 503 with `netlist2schematic-unavailable`. The ordinary database health endpoint returned 200. The harness closed both servers and dropped its temporary schema.

<details>
<summary>Successful job view returned by GET</summary>

```json
{
  "jobId": "d1ecb8581b7b40b58d0fdfaa96355cfa",
  "status": "succeeded",
  "stage": "verified",
  "runId": 233,
  "leaseSeconds": 8,
  "totalSeconds": 300,
  "executionSeconds": 1.802337625,
  "progress": {
    "cell": 1,
    "cells": 1,
    "evaluations": 0,
    "budget": 0
  },
  "results": [
    {
      "documentId": "document-8ee94dca21eca1f0",
      "result": {
        "edits": [
          { "kind": "set_document_grid", "grid": 2 },
          { "kind": "rotate_instance", "instanceId": "C1", "rotation": 90 },
          {
            "kind": "move_instance",
            "instanceId": "C1",
            "position": { "x": 264, "y": 170 }
          },
          { "kind": "rotate_instance", "instanceId": "R1", "rotation": 90 },
          {
            "kind": "move_instance",
            "instanceId": "R1",
            "position": { "x": 364, "y": 170 }
          },
          { "kind": "rotate_instance", "instanceId": "V1", "rotation": 90 },
          {
            "kind": "move_instance",
            "instanceId": "V1",
            "position": { "x": 464, "y": 170 }
          },
          {
            "kind": "upsert_connectivity_evidence",
            "evidence": {
              "id": "n2s-claim-4fa5bd791a48957ef1",
              "kind": "name-claim",
              "name": "0",
              "netId": "net-89e480092dc336ed",
              "owner": {
                "kind": "power-marker",
                "objectId": "n2s-power-7f85d3fe6f6e3f78dc"
              },
              "scope": "global",
              "powerDomain": "ground"
            }
          },
          {
            "kind": "add_instance",
            "instance": {
              "id": "n2s-power-7f85d3fe6f6e3f78dc",
              "symbolId": "ground",
              "placement": {
                "position": { "x": 244, "y": 194 },
                "rotation": 0,
                "mirror": "none"
              }
            }
          },
          {
            "kind": "upsert_connectivity_evidence",
            "evidence": {
              "id": "n2s-claim-e096af3ca447857d45",
              "kind": "name-claim",
              "name": "0",
              "netId": "net-89e480092dc336ed",
              "owner": {
                "kind": "power-marker",
                "objectId": "n2s-power-1bb785a16e0db1dfe7"
              },
              "scope": "global",
              "powerDomain": "ground"
            }
          },
          {
            "kind": "add_instance",
            "instance": {
              "id": "n2s-power-1bb785a16e0db1dfe7",
              "symbolId": "ground",
              "placement": {
                "position": { "x": 444, "y": 194 },
                "rotation": 0,
                "mirror": "none"
              }
            }
          },
          {
            "kind": "set_route_path",
            "route": {
              "id": "n2s-route-16abf9c8dc023b0b87",
              "netId": "net-3cc118a1672a4767",
              "start": {
                "kind": "terminal",
                "instanceId": "R1",
                "pinName": "1"
              },
              "legs": [
                {
                  "id": "n2s-leg-5e98d63fc711af9f19",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-5e98d63fc711af9f19",
                    "position": { "x": 402, "y": 170 }
                  }
                },
                {
                  "id": "n2s-leg-c434f6148d453c953d",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-c434f6148d453c953d",
                    "position": { "x": 402, "y": 204 }
                  }
                },
                {
                  "id": "n2s-leg-86602ec96ad2def070",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-86602ec96ad2def070",
                    "position": { "x": 502, "y": 204 }
                  }
                },
                {
                  "id": "n2s-leg-051fcb795c2f0f3daa",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-051fcb795c2f0f3daa",
                    "position": { "x": 502, "y": 170 }
                  }
                },
                {
                  "id": "n2s-leg-d3abfa7e601f5cf52f",
                  "mode": "manual",
                  "to": {
                    "kind": "endpoint",
                    "endpoint": {
                      "kind": "terminal",
                      "instanceId": "V1",
                      "pinName": "+"
                    }
                  }
                }
              ]
            }
          },
          {
            "kind": "set_route_path",
            "route": {
              "id": "n2s-route-5205b8cebcf1f99639",
              "netId": "net-232eaf9b4907ccf7",
              "start": {
                "kind": "terminal",
                "instanceId": "C1",
                "pinName": "1"
              },
              "legs": [
                {
                  "id": "n2s-leg-6764e9de3faed0f793",
                  "mode": "manual",
                  "to": {
                    "kind": "endpoint",
                    "endpoint": {
                      "kind": "terminal",
                      "instanceId": "R1",
                      "pinName": "2"
                    }
                  }
                }
              ]
            }
          },
          {
            "kind": "set_route_path",
            "route": {
              "id": "n2s-route-41177509f5116a2cd8",
              "netId": "net-89e480092dc336ed",
              "start": {
                "kind": "terminal",
                "instanceId": "C1",
                "pinName": "2"
              },
              "legs": [
                {
                  "id": "n2s-leg-d70f95a73d34a0f7b2",
                  "mode": "manual",
                  "to": {
                    "kind": "endpoint",
                    "endpoint": {
                      "kind": "terminal",
                      "instanceId": "n2s-power-7f85d3fe6f6e3f78dc",
                      "pinName": "0"
                    }
                  }
                }
              ]
            }
          },
          {
            "kind": "set_route_path",
            "route": {
              "id": "n2s-route-2641c23505b961ebff",
              "netId": "net-89e480092dc336ed",
              "start": {
                "kind": "terminal",
                "instanceId": "V1",
                "pinName": "-"
              },
              "legs": [
                {
                  "id": "n2s-leg-a2d65239717b4738a4",
                  "mode": "manual",
                  "to": {
                    "kind": "endpoint",
                    "endpoint": {
                      "kind": "terminal",
                      "instanceId": "n2s-power-1bb785a16e0db1dfe7",
                      "pinName": "0"
                    }
                  }
                }
              ]
            }
          },
          {
            "kind": "move_instance",
            "instanceId": "n2s-power-1bb785a16e0db1dfe7",
            "position": { "x": 444, "y": 190 }
          },
          {
            "kind": "set_route_path",
            "route": {
              "id": "n2s-route-2641c23505b961ebff",
              "netId": "net-89e480092dc336ed",
              "start": {
                "kind": "terminal",
                "instanceId": "V1",
                "pinName": "-"
              },
              "legs": [
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-0",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-0",
                    "position": { "x": 432, "y": 170 }
                  }
                },
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-1",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-1",
                    "position": { "x": 432, "y": 168 }
                  }
                },
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-2",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-2",
                    "position": { "x": 444, "y": 168 }
                  }
                },
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-3",
                  "mode": "manual",
                  "to": {
                    "kind": "endpoint",
                    "endpoint": {
                      "kind": "terminal",
                      "instanceId": "n2s-power-1bb785a16e0db1dfe7",
                      "pinName": "0"
                    }
                  }
                }
              ]
            }
          }
        ],
        "groups": [],
        "diagnostics": []
      },
      "resultKind": "complete",
      "milliseconds": 1441.478
    }
  ]
}
```

</details>

## Deviations and open questions

- The repository supplies identity and origin policy for its three deployment modes. Account job reads use the same account binding as private Projects. Execution time is visible while a job runs.
- The bridge replays the repository-specific draft membership joins before marker seating. The worker uses the shared Node bridge and the posted in-memory model. A refused Document follows upstream's shape and omits `resultKind`.
- The manager accepts JavaScript safe integer run ids so the echoed id is exact. It checks the configured Python interpreter once at startup. Job directories are private to the server account and support local diagnosis even after the corresponding in-memory view retires.
- Step 7 explicitly required the accounts contract row in `apps/server/src/app.test.ts`, so that test file is included. On Windows, the manager requests a cooperative abort over Node IPC before its process-tree kill fallback. Process-group acceptance ran on macOS.
