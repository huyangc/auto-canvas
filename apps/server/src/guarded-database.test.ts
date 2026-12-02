import { describe, expect, it } from "vitest";
import {
  GuardedConfigurationError,
  guardedPostgresUrl,
  notebookDatabase,
  notebookPublicOrigin,
} from "./guarded-database.js";

const name63 = "n".repeat(63);

describe("guardedPostgresUrl", () => {
  it.each([
    ["postgresql://h/db", "db"],
    ["postgres://u:p@h:5432/db", "db"],
    ["postgresql://u@127.0.0.1/a_b-1", "a_b-1"],
    ["postgresql://[::1]:5432/db", "db"],
    [`postgresql://h/${name63}`, name63],
  ])("accepts %s", (value, database) => {
    expect(guardedPostgresUrl(value)).toBe(database);
  });

  it.each([
    ["an empty value", ""],
    ["no value", undefined],
    ["a SQLite URL", "sqlite:///x"],
    ["another scheme", "mysql://h/db"],
    ["no host", "postgresql:///db"],
    ["no database name", "postgresql://h/"],
    ["?dbname=", "postgresql://h/db?dbname=other"],
    ["?host=", "postgresql://h/db?host=/tmp"],
    ["?service=", "postgresql://h/db?service=x"],
    ["?options=", "postgresql://h/db?options=-csearch_path%3Dx"],
    ["a fragment", "postgresql://h/db#x"],
    ["a percent sign in the name", "postgresql://h/d%62"],
    ["a percent sign in the host", "postgresql://%2Ftmp/db"],
    ["a second path segment", "postgresql://h/db/extra"],
    ["a space in the name", "postgresql://h/my db"],
    ["a 64-character name", `postgresql://h/${"n".repeat(64)}`],
    ["a non-numeric port", "postgresql://h:port/db"],
    ["a port outside 1-65535", "postgresql://h:65536/db"],
    ["text before the scheme", " postgresql://h/db"],
    ["a socket directory as host", "postgresql://%2Fvar%2Frun/db"],
    ["a bracketed host that is no IPv6 address", "postgresql://[:::]/db"],
    [
      "a password that is not valid percent-encoding",
      "postgresql://u:%FF@h/db",
    ],
    [
      "a user name that is not valid percent-encoding",
      "postgresql://%E0%A4%A@h/db",
    ],
    ["a bracketed host with too few groups", "postgresql://[1:2:3]/db"],
    ["a password that decodes to a NUL", "postgresql://u:p%00w@h/db"],
    ["a user name that decodes to a NUL", "postgresql://u%00x:p@h/db"],
  ])("refuses %s", (_case, value) => {
    expect(() => guardedPostgresUrl(value)).toThrow(GuardedConfigurationError);
  });

  it("names neither credential when one decodes to a NUL", () => {
    for (const value of [
      "postgresql://Us3rName:S3cr%00tPw@h/db",
      "postgresql://Us3r%00Name:S3cretPw@h/db",
    ]) {
      let message = "";
      try {
        guardedPostgresUrl(value);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain("NUL");
      for (const part of ["Us3r", "Name", "S3cr", "tPw"])
        expect(message).not.toContain(part);
    }
  });

  it("never names the password of a refused value", () => {
    for (const value of [
      "postgresql://u:S3cretPw@h/db?dbname=x",
      "postgresql://u:S3cretPw@/db",
      "postgresql://u:S3cretPw@h/db#x",
      "postgresql://u:S3cretPw@h:99999/db",
    ]) {
      let message = "";
      try {
        guardedPostgresUrl(value);
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).not.toBe("");
      expect(message).not.toContain("S3cretPw");
    }
  });
});

const VALID = "DATABASE_URL=postgresql://u:p@h/db";
const lines = (...text: string[]) => text.join("\n") + "\n";

function refusal(text: string): string {
  try {
    notebookDatabase(text);
  } catch (error) {
    expect(error).toBeInstanceOf(GuardedConfigurationError);
    return (error as Error).message;
  }
  throw new Error("notebookDatabase accepted the file");
}

describe("notebookDatabase", () => {
  it.each([
    ["an unquoted value", VALID],
    ["export", "export DATABASE_URL=postgresql://u:p@h/db"],
    ["a double-quoted value", 'DATABASE_URL="postgresql://u:p@h/db"'],
    ["a single-quoted value", "DATABASE_URL='postgresql://u:p@h/db'"],
    [
      "leading and trailing blanks",
      " \t export  DATABASE_URL=postgresql://u:p@h/db \t",
    ],
    [
      "a commented assignment beside a real one",
      lines("# DATABASE_URL=sqlite:///.local/x.db", VALID),
    ],
    [
      "keys that only resemble DATABASE_URL",
      lines(
        "SHADOW_DATABASE_URL=postgresql://h/shadow",
        VALID,
        "DATABASE_URL_BACKUP=postgresql://h/backup",
        "AUTO_CANVAS_DATABASE_URL=postgresql://h/canvas",
      ),
    ],
    [
      "other keys with empty, quoted and unquoted literal values",
      lines(
        "EMPTY=",
        'QUOTED="a b !"',
        "SINGLE='$HOME `x`'",
        "PLAIN=a:b,c=d",
        VALID,
      ),
    ],
    [
      "plain strings a deployment may set",
      lines(
        "PATH=/usr/bin:/bin",
        "HOSTNAME=box",
        "LANG=C.UTF-8",
        "LC_ALL=C",
        VALID,
      ),
    ],
    ["no trailing newline", `# comment\n\n${VALID}`],
  ])("accepts %s", (_case, text) => {
    expect(notebookDatabase(text)).toBe("db");
  });

  it("returns null for silicon-notebook's SQLite form", () => {
    expect(notebookDatabase("DATABASE_URL=sqlite:///x\n")).toBeNull();
    expect(
      notebookDatabase('DATABASE_URL="sqlite:///.local/silicon_notebook.db"'),
    ).toBeNull();
  });

  it.each([
    ["no DATABASE_URL key", lines("OTHER=1"), "no DATABASE_URL"],
    ["two DATABASE_URL keys", lines(VALID, "OTHER=1", VALID), "line 3"],
    [
      "a database_url key alone",
      lines("database_url=postgresql://h/db"),
      "line 1",
    ],
    [
      "a database_url key beside the upper-case one",
      lines(VALID, "Database_Url=postgresql://h/other"),
      "line 2",
    ],
    [
      "a default expansion",
      lines("A=1", 'DATABASE_URL="${DATABASE_URL:-sqlite:///x}"'),
      "line 2",
    ],
    ["a variable", lines("DATABASE_URL=$OTHER"), "line 1"],
    ["a backquoted command", lines("DATABASE_URL=`cmd`"), "line 1"],
    ["a command substitution", lines("DATABASE_URL=$(cmd)"), "line 1"],
    ["an inactive assignment", lines("if false; then", VALID, "fi"), "line 1"],
    [
      "a value continued inside quotes",
      lines('DATABASE_URL="postgresql://u:p@h/', 'db"'),
      "line 1",
    ],
    ["a command after a value", lines(`${VALID}; other`), "line 1"],
    [
      "an unterminated quote",
      lines("A=1", "DATABASE_URL='postgresql://h/db"),
      "line 2",
    ],
    ["echo elsewhere", lines(VALID, "echo hi"), "line 2"],
    ["unset elsewhere", lines(VALID, "unset DATABASE_URL"), "line 2"],
    ["source elsewhere", lines("source other", VALID), "line 1"],
    ["another key with an expansion", lines(VALID, "OTHER=$HOME"), "line 2"],
    ["CRLF line ends", `A=1\r\n${VALID}\r\n`, "line 1"],
    ["a NUL inside a comment", `A=1\n# x\0y\n${VALID}\n`, "line 2"],
    ["OPTIND", lines("OPTIND=2", VALID), "line 1"],
    ["BASH_ENV", lines(VALID, "BASH_ENV=/tmp/x"), "line 2"],
    ["HISTFILESIZE", lines(VALID, "HISTFILESIZE=1"), "line 2"],
    ["IFS", lines("IFS=x", VALID), "line 1"],
    [
      "SILICON_NOTEBOOK_ENV_FILE",
      lines(VALID, "SILICON_NOTEBOOK_ENV_FILE=/tmp/other.env"),
      "line 2",
    ],
    [
      "a SQLite URL with a host",
      lines("A=1", "DATABASE_URL=sqlite://host/x"),
      "line 2",
    ],
    ["a SQLite URL without a path", lines("DATABASE_URL=sqlite:///"), "line 1"],
    [
      "a PostgreSQL URL outside the guarded form",
      lines("DATABASE_URL=postgresql:///db"),
      "line 1",
    ],
    ["an empty value", lines("DATABASE_URL="), "line 1"],
  ])("refuses %s", (_case, text, expected) => {
    expect(refusal(text)).toContain(expected);
  });

  it("never names a value from the file", () => {
    const secret = "S3cretValue";
    for (const text of [
      lines(`DATABASE_URL=postgresql://u:${secret}@h/db?dbname=x`),
      lines(`DATABASE_URL="${secret}$HOME"`),
      lines(VALID, `OTHER=${secret}$x`),
      lines(`database_url=${secret}`),
      `DATABASE_URL=${secret}\r\n`,
      lines(VALID, `IFS=${secret}`),
    ])
      expect(refusal(text)).not.toContain(secret);
  });

  it("reads silicon-notebook's shipped .env.example", () => {
    // The active lines of silicon-notebook's .env.example at the revision the
    // T164 plan cites, secret-looking values replaced; a copy, so the test
    // does not depend on the sibling checkout.
    const example = lines(
      "SILICON_NOTEBOOK_ENV=development",
      "SILICON_NOTEBOOK_ADMIN_PASSWORD=change-me",
      "SILICON_NOTEBOOK_AUTH_OPTIONAL=false",
      "DATABASE_URL=postgresql://silicon_app:change-me@127.0.0.1:5432/silicon_notebook",
      "# DATABASE_URL=sqlite:///.local/silicon_notebook.db",
      "SILICON_NOTEBOOK_STORAGE_DIR=.local/storage",
      "NEXT_PUBLIC_API_BASE_URL=http://localhost:8000/api",
      "MODEL_SERVICES_CONFIG=.local/model-services.toml",
      'SYSTEM_GENERAL_API_KEY=""',
      'SYSTEM_REASONING_API_KEY=""',
      'SYSTEM_EMBEDDING_API_KEY=""',
      'SYSTEM_RERANK_API_KEY=""',
      "EMBED_DIM=1024",
    );
    expect(notebookDatabase(example)).toBe("silicon_notebook");
  });
});

describe("notebookPublicOrigin", () => {
  it("derives intranet plain-HTTP and HTTPS origins from PUBLIC_WEB_BASE_URL", () => {
    expect(
      notebookPublicOrigin(
        lines(VALID, "PUBLIC_WEB_BASE_URL=http://10.10.1.5:3000/"),
      ),
    ).toBe("http://10.10.1.5:3000");
    expect(
      notebookPublicOrigin(
        lines(VALID, 'PUBLIC_WEB_BASE_URL="http://192.168.1.20:3000"'),
      ),
    ).toBe("http://192.168.1.20:3000");
    expect(
      notebookPublicOrigin(
        lines(VALID, "export PUBLIC_WEB_BASE_URL='https://notebook.internal/'"),
      ),
    ).toBe("https://notebook.internal");
    expect(
      notebookPublicOrigin(
        lines(VALID, "PUBLIC_WEB_BASE_URL=http://silicon_notebook:3000"),
      ),
    ).toBe("http://silicon_notebook:3000");
    expect(
      notebookPublicOrigin(
        lines(VALID, 'PUBLIC_WEB_BASE_URL="http://[fd00::1]:3000"'),
      ),
    ).toBe("http://[fd00::1]:3000");
    // Non-loopback IPv4-mapped IPv6 whose first hextet starts with "7f" (7.240.1.2 -> 7f0:102) is valid.
    expect(
      notebookPublicOrigin(
        lines(VALID, 'PUBLIC_WEB_BASE_URL="http://[::ffff:7.240.1.2]:3000"'),
      ),
    ).toBe("http://[::ffff:7f0:102]:3000");
    // silicon-notebook loads .env case-insensitively.
    expect(
      notebookPublicOrigin(
        lines(VALID, "public_web_base_url=http://notebook.internal:3000"),
      ),
    ).toBe("http://notebook.internal:3000");
    expect(
      notebookPublicOrigin(
        lines(
          VALID,
          "public_web_base_url=http://notebook.internal:3000",
          "AUTO_CANVAS_PUBLIC_ORIGIN=http://canvas.internal:8080",
        ),
      ),
    ).toBe("http://canvas.internal:8080");
  });

  it("prefers AUTO_CANVAS_PUBLIC_ORIGIN over PUBLIC_WEB_BASE_URL and never infers from MCP_PUBLIC_URL", () => {
    expect(
      notebookPublicOrigin(
        lines(
          VALID,
          "PUBLIC_WEB_BASE_URL=http://10.10.1.5:3000",
          "AUTO_CANVAS_PUBLIC_ORIGIN=http://canvas.internal:8080/",
        ),
      ),
    ).toBe("http://canvas.internal:8080");
    // Split-origin deployments may point MCP_PUBLIC_URL at a backend port
    // without the /canvas rewrite; do not advertise that host for Canvas MCP.
    expect(
      notebookPublicOrigin(
        lines(VALID, "MCP_PUBLIC_URL=http://10.10.1.5:8000/mcp"),
      ),
    ).toBeUndefined();
  });

  it("skips loopback, wildcard, credentialed, or malformed URLs in PUBLIC_WEB_BASE_URL", () => {
    for (const ignored of [
      "http://127.0.0.1:3000",
      "http://127.0.1.1:3000",
      "http://localhost:3000",
      "http://localhost.:3000",
      "http://app.localhost:3000",
      "http://app.localhost.:3000",
      "http://*:3000",
      "http://*.internal:3000",
      "http://[::1]:3000",
      "http://0.0.0.0:3000",
      "http://[::]:3000",
      "http://[::ffff:127.0.0.1]:3000",
      "http://[::ffff:127.255.255.254]:3000",
      "https://${PUBLIC_HOST}",
      "http://user:pass@10.10.1.5:3000",
      "ftp://10.10.1.5:3000",
      "https:443",
      "https:/notebook.internal:3000",
      "not-a-url",
      "",
    ]) {
      expect(
        notebookPublicOrigin(lines(VALID, `PUBLIC_WEB_BASE_URL="${ignored}"`)),
        ignored,
      ).toBeUndefined();
    }

    // Unresolved variable placeholders in single-quoted assignments are rejected even for AUTO_CANVAS_PUBLIC_ORIGIN.
    expect(
      notebookPublicOrigin(
        lines(VALID, "AUTO_CANVAS_PUBLIC_ORIGIN='https://${PUBLIC_HOST}'"),
      ),
    ).toBeUndefined();

    // Wildcard AUTO_CANVAS_PUBLIC_ORIGIN falls through to valid PUBLIC_WEB_BASE_URL.
    expect(
      notebookPublicOrigin(
        lines(
          VALID,
          "AUTO_CANVAS_PUBLIC_ORIGIN='http://*:3000'",
          "PUBLIC_WEB_BASE_URL=http://10.10.1.5:3000",
        ),
      ),
    ).toBe("http://10.10.1.5:3000");
  });

  it("returns undefined on empty or control-character input without throwing", () => {
    expect(notebookPublicOrigin(lines(VALID))).toBeUndefined();
    expect(
      notebookPublicOrigin("PUBLIC_WEB_BASE_URL=http://10.10.1.5:3000\r\n"),
    ).toBeUndefined();
  });
});
