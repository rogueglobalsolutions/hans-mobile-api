import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { assertProductionEnvironment, OPTIONAL_PRODUCTION_VARIABLES, REQUIRED_PRODUCTION_VARIABLES,
  validateProductionEnvironment } from "./productionEnvironment";

function fixtureStripeKey(type: "sk" | "pk" | "rk", mode: "live" | "test" = "live") {
  // Keep synthetic fixtures from being mistaken for committed provider credentials.
  return [type, mode, "fixtureNotAnActualProviderCredential123"].join("_");
}

function validEnvironment(): Record<string, string> {
  return {
    NODE_ENV: "production",
    DATABASE_URL: "postgresql://fixture_admin:fixtureDbCredential123@127.0.0.1:5432/fixture_db",
    JWT_SECRET: "e4b215d8a9675c0f681ba23f57de09c8731e46a0c25b97d6948fc3720dab1356",
    PUBLIC_API_URL: "https://api.example.test",
    STRIPE_SECRET_KEY: fixtureStripeKey("sk"),
    STRIPE_PUBLISHABLE_KEY: fixtureStripeKey("pk"),
    STRIPE_WEBHOOK_SECRET: "whsec_fixtureSigningNotAnActualSecret123",
    SMTP_HOST: "smtp.example.test", SMTP_PORT: "587", SMTP_USER: "fixture_smtp_user",
    SMTP_PASS: "fixture_smtp_credential", EMAIL_FROM: "Hans Test <hans@example.test>",
    UPS_ENV: "production", UPS_CLIENT_ID: "fixtureUpsClientId", UPS_CLIENT_SECRET: "fixtureUpsSecret",
    UPS_ACCOUNT_NUMBER: "ABC123", UPS_SHIPPER_NAME: "Hans Fixture", UPS_SHIPPER_ADDRESS1: "100 Fixture Street",
    UPS_SHIPPER_CITY: "Los Angeles", UPS_SHIPPER_STATE: "CA", UPS_SHIPPER_ZIP: "90012",
    UPS_SHIPPER_COUNTRY: "US", UPS_SHIPPER_PHONE: "+1 (213) 555-0100",
    ZOOM_MEETING_LINK: "https://example.test/meeting/fixture",
  };
}

test("complete production configuration passes without requiring optional settings", () => {
  const env = validEnvironment();
  for (const name of OPTIONAL_PRODUCTION_VARIABLES) assert.equal(env[name], undefined);
  assert.deepEqual(validateProductionEnvironment(env), []);
  assert.doesNotThrow(() => assertProductionEnvironment(env));
});

for (const name of REQUIRED_PRODUCTION_VARIABLES) {
  test(`${name} is required and cannot be blank or a placeholder`, () => {
    for (const value of [undefined, "", "   ", "your-placeholder", "<replace-me>"]) {
      const env: Record<string, string | undefined> = { ...validEnvironment(), [name]: value };
      const issues = validateProductionEnvironment(env);
      assert.deepEqual(issues.map(issue => issue.variable), [name]);
      assert.throws(() => assertProductionEnvironment(env), /Production environment validation failed/);
    }
  });
}

const invalidSettings: [string, string][] = [
  ["NODE_ENV", "development"], ["NODE_ENV", "test"],
  ["DATABASE_URL", "mysql://fixture:credential@localhost/db"],
  ["DATABASE_URL", "postgresql://localhost/db"], ["DATABASE_URL", "postgresql://user:password@localhost/db"],
  ["DATABASE_URL", "postgresql://user:credential@localhost"], ["DATABASE_URL", "postgresql://user:%ZZ@localhost/db"],
  ["JWT_SECRET", "short"], ["JWT_SECRET", "a".repeat(64)], ["JWT_SECRET", "supersecret-123456789012345678901234567890"],
  ["PORT", "0"], ["PORT", "65536"], ["PORT", "5656abc"], ["PORT", "5.5"],
  ["PUBLIC_API_URL", "http://api.example.test"], ["PUBLIC_API_URL", "https://api.example.test/api"],
  ["PUBLIC_API_URL", "https://localhost"], ["PUBLIC_API_URL", "https://127.0.0.1"],
  ["PUBLIC_API_URL", "https://user:credential@api.example.test"], ["PUBLIC_API_URL", "https://api.example.test?token=fixture"],
  ["STRIPE_SECRET_KEY", fixtureStripeKey("sk", "test")],
  ["STRIPE_PUBLISHABLE_KEY", fixtureStripeKey("pk", "test")],
  ["STRIPE_WEBHOOK_SECRET", fixtureStripeKey("sk")],
  ["STRIPE_PRICE_OBSERVER", "prod_fixture123"], ["STRIPE_PRICE_SPECIAL_OFFER", "invalid"],
  ["SMTP_HOST", "https://smtp.example.test"], ["SMTP_HOST", "smtp.example.test:587"],
  ["SMTP_PORT", "abc"], ["SMTP_PORT", "0"], ["SMTP_PORT", "65536"], ["SMTP_PORT", "465"],
  ["EMAIL_FROM", "not-an-email"], ["EMAIL_FROM", "Name <hans@example.test"],
  ["UPS_ENV", "sandbox"], ["UPS_ENV", "live"], ["UPS_ACCOUNT_NUMBER", "123"],
  ["UPS_CLIENT_ID", "client id"], ["UPS_CLIENT_SECRET", "secret with whitespace"],
  ["UPS_SHIPPER_STATE", "California"], ["UPS_SHIPPER_STATE", "ca"], ["UPS_SHIPPER_ZIP", "1234"],
  ["UPS_SHIPPER_COUNTRY", "United States"], ["UPS_SHIPPER_COUNTRY", "CA"],
  ["UPS_SHIPPER_PHONE", "123"], ["UPS_SHIPPER_PHONE", "213-555-0100 ext 3"],
  ["UPS_DEFAULT_PACKAGE_WEIGHT_LBS", "0"], ["UPS_DEFAULT_PACKAGE_WEIGHT_LBS", "-1"],
  ["UPS_DEFAULT_PACKAGE_WEIGHT_LBS", "Infinity"], ["UPS_DEFAULT_PACKAGE_WEIGHT_LBS", "1kg"],
  ["ZOOM_MEETING_LINK", "http://example.test/meeting"], ["ZOOM_MEETING_LINK", "invalid-url"],
  ["ZOOM_MEETING_LINK", "https://user:credential@example.test/meeting"],
  ["EXPO_ACCESS_TOKEN", "token with spaces"], ["PRODUCT_CATALOG_FILE", "all_products_test.json"],
  ["PRODUCT_CATALOG_FILE", "/tmp/all_products_test.json"],
];

test("invalid modes, credentials, addresses, ports and optional overrides are rejected", () => {
  for (const [name, value] of invalidSettings) {
    assert.deepEqual(validateProductionEnvironment({ ...validEnvironment(), [name]: value }).map(issue => issue.variable), [name], name);
  }
});

test("valid optional overrides and formatted production fields pass", () => {
  const env = { ...validEnvironment(), PORT: "5656", UPS_SHIPPER_ADDRESS2: "",
    UPS_SHIPPER_ZIP: "90012-1234", UPS_DEFAULT_PACKAGE_WEIGHT_LBS: "0.5",
    EXPO_ACCESS_TOKEN: "fixtureExpoAccessToken", PRODUCT_CATALOG_FILE: "all_products.json" };
  for (const name of OPTIONAL_PRODUCTION_VARIABLES.filter(name => name.startsWith("STRIPE_PRICE_"))) {
    Object.assign(env, { [name]: "price_fixturePrice123" });
  }
  assert.deepEqual(validateProductionEnvironment(env), []);
  assert.deepEqual(validateProductionEnvironment({ ...env, SMTP_HOST: "SMTP.EXAMPLE.TEST" }), []);
  assert.deepEqual(validateProductionEnvironment({ ...env, STRIPE_SECRET_KEY: fixtureStripeKey("rk") }), []);
});

test("errors aggregate all missing names without exposing any values or unknown names", () => {
  const marker = "private-marker-never-log-123456789";
  const env = { ...validEnvironment(), JWT_SECRET: marker + "\n", SMTP_PASS: marker + "\n",
    DATABASE_URL: `postgresql://fixture:${marker}@`, [marker]: marker, UPS_ENV: "" };
  const issues = validateProductionEnvironment(env);
  assert.deepEqual(issues.map(issue => issue.variable).sort(), ["DATABASE_URL", "JWT_SECRET", "SMTP_PASS", "UPS_ENV"]);
  assert.equal(JSON.stringify(issues).includes(marker), false);
  assert.throws(() => assertProductionEnvironment(env), error => error instanceof Error && !error.message.includes(marker));
  assert.equal(validateProductionEnvironment({}).length, REQUIRED_PRODUCTION_VARIABLES.length);
});

test("all runtime environment variable references must have a validation policy", () => {
  const root = path.resolve(__dirname, "../../src");
  const known = new Set<string>([...REQUIRED_PRODUCTION_VARIABLES, ...OPTIONAL_PRODUCTION_VARIABLES]);
  const references = new Set<string>();
  function scan(directory: string) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.name === "generated") continue;
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) scan(file);
      else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts")) {
        const source = fs.readFileSync(file, "utf8");
        for (const match of source.matchAll(/process\.env(?:\.([A-Z][A-Z0-9_]*)|\[["']([A-Z][A-Z0-9_]*)["']\])|getPriceId\(["']([A-Z][A-Z0-9_]*)["']/g)) {
          references.add(match[1] || match[2] || match[3]);
        }
      }
    }
  }
  scan(root);
  assert.deepEqual([...references].filter(name => !known.has(name)), [], "Register each new runtime variable as required or optional and add appropriate validation.");
});

function runChecker(files: Record<string, Record<string, string>>, overrides: Record<string, string | undefined> = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "hans-env-check-"));
  try {
    for (const [file, variables] of Object.entries(files)) {
      fs.writeFileSync(path.join(directory, file), Object.entries(variables).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join("\n"));
    }
    return spawnSync(process.execPath, [path.resolve(__dirname, "../scripts/checkProductionEnvironment.js")], {
      cwd: directory, env: { NODE_ENV: "production", ...overrides }, encoding: "utf8", timeout: 10_000,
    });
  } finally { fs.rmSync(directory, { recursive: true, force: true }); }
}

test("CLI checks effective production precedence and ignores development overrides", () => {
  const result = runChecker({ ".env": validEnvironment(),
    ".env.development": { STRIPE_SECRET_KEY: fixtureStripeKey("sk", "test") },
    ".env.production": { JWT_SECRET: "short" },
    ".env.production.local": { JWT_SECRET: validEnvironment().JWT_SECRET },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /validation passed/);
  assert.equal(result.stdout.includes(validEnvironment().JWT_SECRET), false);
});

test("CLI fails nonzero for invalid effective settings without leaking credentials", () => {
  const marker = "credential-that-must-not-appear-in-logs";
  const result = runChecker({ ".env": validEnvironment(), ".env.local": { STRIPE_SECRET_KEY: marker } });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /STRIPE_SECRET_KEY/);
  assert.equal((result.stdout + result.stderr).includes(marker), false);
});

test("CLI respects exported variables and reports a missing environment without printing values", () => {
  assert.equal(runChecker({ ".env": validEnvironment(), ".env.production.local": { JWT_SECRET: "short" } },
    { JWT_SECRET: validEnvironment().JWT_SECRET }).status, 0);
  const missing = runChecker({});
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /DATABASE_URL/);
  assert.match(missing.stderr, /JWT_SECRET/);
  assert.equal(runChecker({ ".env": validEnvironment() }, { NODE_ENV: "development" }).status, 1);
});

test("a production marker in a fallback file cannot disguise loading development files", () => {
  const result = runChecker({ ".env": validEnvironment() }, { NODE_ENV: undefined });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /NODE_ENV: must be set to production before environment files are loaded/);
});
