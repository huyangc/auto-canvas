# T233 report — round 3

## Summary

Local-mode job routes now check the request hostname. The server reserves staging space for each Document, and the worker removes the staged engine after processing that Document. An enabled server holds an exclusive lock on its job root. Shutdown gives an active worker up to two seconds to exit, including when cancellation is already underway.

## Steps

| Plan step                           | Status | Evidence                                                                                                                                                                                                         |
| ----------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1–2. Browser result and worker      | Done   | The real RC result replayed as 17 edits with equal electrical graphs. The mixed-Document slow test checked both the refusal and the successful result, and confirmed both staged engine directories were absent. |
| 3–5. Admission, routes and shutdown | Done   | Regression tests exercised the host check on every route, the two-Document storage threshold, lock ownership and recovery, and shutdown during ordinary execution and pending cancellation.                      |
| 6–7. Launch and tests               | Done   | Both packages built. The built accounts server handled the RC job, DELETE, lease expiry and unavailable mode. Command results follow below.                                                                      |
| 8–9. Spec and report                | Done   | The server spec records valid local hosts, the size formula, root ownership and shutdown timing. The successful GET response is included below.                                                                  |

## Review findings addressed

1. **Local hosts (P1).** All four job routes check the request URL hostname in local mode. Tests exercised the Vite and direct-server ports, a localhost subdomain and IPv6 loopback. Every route returned 403 for `evil.example:4310` with a matching Origin. The allowed hosts reached the service availability check.
2. **Per-Document storage (P1).** Admission adds the Document count times the larger of 16 MiB and three times the measured engine tree size. A two-Document request at the exact reservation was accepted. Reducing the available budget by one byte returned 507 and created no job directory. The worker removes each cell's staged engine in a `finally` block. For the live RC run the request was 14,778 bytes, the reservation was 20,228,832 bytes and the finished directory held 345,975 bytes.
3. **Shutdown grace (P2).** Shutdown shortens an active worker's grace to two seconds, bounded by any earlier escalation or hard deadline. The fake-clock tests saw SIGTERM through 1,999 ms and SIGKILL at 2,000 ms, including after an editor cancellation. The existing tests cover ten-second cancellation grace, detached group termination, the hard deadline and waiting for worker exit.
4. **Exclusive root (P2).** An enabled manager creates `server.lock` exclusively with its pid. A competing manager reports the live owner's pid. Stale-lock recovery serializes removal and rechecks the owner before unlinking. Pruning skips the lock. Tests covered takeover of an exited child's pid, a second manager in the same process, reacquisition after close, repeated close and preservation of a replacement pid.

## Acceptance results

Commands ran from the worktree. `PY` denotes `/private/tmp/claude-501/s/931121252636/scratchpad/n2s/.venv/bin/python`.

```text
pnpm --filter "@icm/netlist2schematic-bridge..." build && pnpm --filter @icm/server build
  0 — bridge and server built, including the headless bundle.
pnpm vitest run packages/netlist2schematic-bridge apps/server/src/netlist2schematic-jobs.test.ts
  0 — 101 passed in 12 files.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm vitest run apps/server
  0 — 523 passed in 32 files.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm vitest run --mode slow --project slow packages/netlist2schematic-bridge/test
  0 — 12 passed in 2 files.
AUTO_CANVAS_N2S_PYTHON="$PY" pnpm engines:n2s:test
  0 — 2,714 engine tests, including 15 skips and the two expected upstream failures (attachment-source data and legacy presentation bytes). All 21 bridge Python tests passed.
pnpm engines:vendor:check
  0 — 593 vendored files verified at e19aad88dd342afddd5ed95529fadfbb92878389.
pnpm format:check && pnpm docs:check && pnpm lint && pnpm deadcode && pnpm typecheck
  0 — formatting passed, Markdown links validated in 74 files, lint reported 0 errors and 4,567 warnings, both Knip passes and typecheck completed.
AUTO_CANVAS_TEST_DATABASE_URL=postgresql:///auto_canvas_test_2 pnpm test:local
  0 — 10,593 passed, 7 skipped. Vitest reported 928 passing and 2 skipped files.
AUTO_CANVAS_N2S_PYTHON="$PY" node /tmp/t233-r3-live.mjs
  0 — RC replay, DELETE, lease expiry, process exit and unavailable mode passed.
```

The first build caught an incorrect optional argument at the notebook registration call. The corrected build preserves the notebook registration signature. Initial sandboxed test runs reported `connect EPERM 127.0.0.1:5432` and `spawnSync ps EPERM`. The PostgreSQL and process-inspection suites passed with local access.

## Investigation results

The implementer reran the lead's live harness with round-specific temporary paths. It registered and signed in through the built accounts server on `127.0.0.1:4321`, using an isolated schema in `auto_canvas_test_2`. Polling every two seconds observed the verified RC result after **2.198 s**. Applying the returned edits with `executeTransaction` preserved the posted Project's electrical graph.

DELETE during Python execution cancelled the job and both observed process groups exited within **104 ms**. After polling stopped, lease expiry cancelled a 32-Document job with the lease message and both groups were gone at **8.447 s**. After restart without the Python setting, all four job routes returned 503 and ordinary server health returned 200.

<details>
<summary>Successful GET response</summary>

```json
{
  "jobId": "72cb5fd41562455e99a270090caedd02",
  "status": "succeeded",
  "stage": "verified",
  "runId": 233,
  "leaseSeconds": 8,
  "totalSeconds": 300,
  "executionSeconds": 1.3141567920000001,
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
      "milliseconds": 1060.639
    }
  ]
}
```

</details>

## Deviations and open questions

The review-approved differences from upstream include ownership and the per-user limit, an 8 MiB request limit, byte and directory admission budgets, and process-group escalation. Round 3 adds the local host check, staging allowance and cleanup, exclusive root ownership and shorter shutdown grace. The byte budget is an admission estimate. The lead's independent live rerun is a separate review step.
