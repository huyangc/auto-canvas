# T233 report — round 2

## Summary

Job admission now checks disk usage before writing a request. Each Document uses the job's shared source file. The manager can terminate detached bridge subprocesses even when the worker ignores SIGTERM. Both development launchers build the bridge. The real RC job returned 17 edits and replay preserved the electrical graph.

## Steps

| Plan steps                        | Status | Evidence                                                                                                                                                                                                               |
| --------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–2. Browser result and worker    | Done   | The complete and draft fixtures pass. The real worker used the shared file, returned a refusal for the unsupported Document and produced an applicable transaction for the RC Document.                                |
| 3–5. Manager, routes and shutdown | Done   | Route and manager tests cover byte reservations, oldest-first pruning, HTTP 507, protected concurrent jobs and escalation. The accounts server passed explicit cancellation, lease expiry and unavailable-mode checks. |
| 6. Development launch             | Done   | Both launch commands select the server and bridge with their workspace dependencies. The combined development build passed.                                                                                            |
| 7. Acceptance                     | Done   | All plan commands exited 0. The full local run passed 10,588 tests with 7 skipped.                                                                                                                                     |
| 8–9. Documentation and report     | Done   | The server spec documents admission and termination. The server README documents the byte setting. The live GET response is included below.                                                                            |

## Review findings addressed

1. **Storage (P1).** The child passes the job-level source path to each bridge run and keeps the serialized bytes for browser verification. POST enforces 8 MiB. Before opening a request file, the manager measures the root, accounts for outstanding reservations and selects the oldest finished job directories needed to fit both limits. The default byte budget is 2 GiB. A 507 writes no request. Concurrent submissions cannot claim the same space. Tests cover two simultaneous POSTs, nested outputs, the 200-directory limit and older active and queued directories.
2. **Detached subprocesses (P2).** The bridge's optional lifecycle hooks maintain an atomic list of live process group ids. The manager kills the worker and listed POSIX groups at escalation or at the 330-second deadline, then waits for the worker's exit before starting the next job. The Windows runner uses its existing tree termination. A fake worker ignored SIGTERM while a real detached `sleep` ran. The test observed SIGKILL, verified the group had disappeared, and checked that the next worker waited for the first to settle. The slow test matched a real Python process group to the registry.
3. **Development builds (P2).** `scripts/dev.sh` and `server:dev` both select `@icm/netlist2schematic-bridge...` and `@icm/server...` for their build. The selection built both entry points successfully. The launcher fixture checks both package filters before Vite starts.

## Acceptance results

All commands ran from the task worktree. `PY` denotes `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

```text
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build
  0 — bridge and server built, including the headless bundle.
pnpm vitest run packages/netlist2schematic-bridge apps/server/src/netlist2schematic-jobs.test.ts
  0 — 97 passed in 12 files.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server
  0 — 518 passed in 32 files.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  0 — 12 passed in 2 files. The first run caught a /var vs /private/var test-path mismatch on macOS. The assertion now resolves the canonical source path.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm engines:n2s:test
  0 — 2714 engine tests, 2 allowlisted failures/errors and 15 skips. All 21 bridge Python tests passed.
pnpm engines:vendor:check
  0 — 593 vendored files verified at e19aad88dd342afddd5ed95529fadfbb92878389.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  0 — formatting passed, Markdown links validated in 74 files, lint reported 0 errors and 4567 warnings, both Knip passes and typecheck completed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  0 — 10588 passed, 7 skipped, across 928 passing and 2 skipped files. The first run had one failure in the launcher build-log assertion. The final run includes the lead-authorized one-line update.
bash -n scripts/dev.sh && pnpm --filter @icm/server... --filter @icm/netlist2schematic-bridge... build
  0 — both development build targets completed.
AUTO_CANVAS_N2S_PYTHON="$PY" node /tmp/t233-r2-live.mjs
  0 — real RC replay, DELETE, lease expiry and unavailable mode passed.
```

## Investigation results

The implementer ran the lead's live harness with round-specific temporary output names. It started the built accounts server at `127.0.0.1:4321`, registered and signed in through the API, and used a temporary schema in `postgresql:///auto_canvas_test_2`. Polling every two seconds observed a verified result in **2.197 seconds**. Applying its 17 edits with `executeTransaction` yielded equal electrical graphs.

DELETE during the Python step cancelled the job and both groups exited within 98 ms. After polling stopped on a 32-Document request, the harness observed lease cancellation and both groups gone at 8.439 seconds. After restart without the interpreter, health, submit, poll and cancel each returned 503 and the ordinary health endpoint returned 200.

<details>
<summary>Successful GET response</summary>

```json
{
  "jobId": "adcb078de55142ad92d5d9f8e20dd881",
  "status": "succeeded",
  "stage": "verified",
  "runId": 233,
  "leaseSeconds": 8,
  "totalSeconds": 300,
  "executionSeconds": 1.3163227910000002,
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
          {
            "kind": "set_document_grid",
            "grid": 2
          },
          {
            "kind": "rotate_instance",
            "instanceId": "C1",
            "rotation": 90
          },
          {
            "kind": "move_instance",
            "instanceId": "C1",
            "position": {
              "x": 264,
              "y": 170
            }
          },
          {
            "kind": "rotate_instance",
            "instanceId": "R1",
            "rotation": 90
          },
          {
            "kind": "move_instance",
            "instanceId": "R1",
            "position": {
              "x": 364,
              "y": 170
            }
          },
          {
            "kind": "rotate_instance",
            "instanceId": "V1",
            "rotation": 90
          },
          {
            "kind": "move_instance",
            "instanceId": "V1",
            "position": {
              "x": 464,
              "y": 170
            }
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
                "position": {
                  "x": 244,
                  "y": 194
                },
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
                "position": {
                  "x": 444,
                  "y": 194
                },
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
                    "position": {
                      "x": 402,
                      "y": 170
                    }
                  }
                },
                {
                  "id": "n2s-leg-c434f6148d453c953d",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-c434f6148d453c953d",
                    "position": {
                      "x": 402,
                      "y": 204
                    }
                  }
                },
                {
                  "id": "n2s-leg-86602ec96ad2def070",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-86602ec96ad2def070",
                    "position": {
                      "x": 502,
                      "y": 204
                    }
                  }
                },
                {
                  "id": "n2s-leg-051fcb795c2f0f3daa",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-bend-051fcb795c2f0f3daa",
                    "position": {
                      "x": 502,
                      "y": 170
                    }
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
            "position": {
              "x": 444,
              "y": 190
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
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-0",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-0",
                    "position": {
                      "x": 432,
                      "y": 170
                    }
                  }
                },
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-1",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-1",
                    "position": {
                      "x": 432,
                      "y": 168
                    }
                  }
                },
                {
                  "id": "n2s-route-2641c23505b961ebff-seat-leg-2",
                  "mode": "manual",
                  "to": {
                    "kind": "bend",
                    "bendId": "n2s-route-2641c23505b961ebff-seat-bend-2",
                    "position": {
                      "x": 444,
                      "y": 168
                    }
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
      "milliseconds": 1062.227
    }
  ]
}
```

</details>

## Deviations and open questions

Round 2 changes upstream's 32 MiB body limit to 8 MiB and adds disk admission with HTTP 507, as requested in review. The byte setting applies to estimates at admission. Actual output sizes can differ. Queued and running jobs reserve the larger of their measured size and the estimate.

The lead extended the round's scope to one line of `scripts/launcher.test.mjs`. Its exact build-log expectation now includes both package filters. The lead's independent live rerun remains part of review handoff.
