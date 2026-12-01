import { z } from "zod";
import {
  createIdentityResolver,
  createNotebookIdentity,
  profileOfBody,
} from "./notebook-identity.js";

const tiers = ["read", "ask", "contribute", "manage", "delete"] as const;
export type NotebookMcpScope = (typeof tiers)[number];
const details = z.object({
  token_id: z.string().min(1).max(200),
  profile_id: z.string().max(200),
  profile_name: z.string().max(200),
  scopes: z.array(z.string()),
  default_notebook_id: z.string().nullish(),
  notebook_ids: z.array(z.string()).default([]),
});

function principalOf(body: unknown) {
  const profile = profileOfBody(body);
  const token = details.parse(body);
  return {
    ...profile,
    tokenId: token.token_id,
    profileId: token.profile_id,
    profileName: token.profile_name,
    scopes: new Set(
      tiers.filter((tier) => token.scopes.includes(tier)),
    ) as ReadonlySet<NotebookMcpScope>,
    defaultNotebookId: token.default_notebook_id ?? null,
    notebookIds: token.notebook_ids,
  };
}
export type NotebookMcpPrincipal = ReturnType<typeof principalOf>;

export function createNotebookMcpIdentity(
  options: Parameters<typeof createNotebookIdentity>[0],
) {
  return createIdentityResolver(
    options,
    "/api/agent-mcp/me",
    (header) =>
      /^Bearer (snm_[A-Za-z0-9._~+/=-]{1,508})$/u.exec(header ?? "")?.[1] ??
      null,
    principalOf,
  );
}
