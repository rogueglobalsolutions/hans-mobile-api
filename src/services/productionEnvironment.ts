type Environment = Readonly<Record<string, string | undefined>>;

export interface EnvironmentIssue {
  variable: string;
  message: string;
}

export const REQUIRED_PRODUCTION_VARIABLES = [
  "NODE_ENV", "DATABASE_URL", "JWT_SECRET", "PUBLIC_API_URL",
  "STRIPE_SECRET_KEY", "STRIPE_PUBLISHABLE_KEY", "STRIPE_WEBHOOK_SECRET",
  "SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASS", "EMAIL_FROM",
  "UPS_ENV", "UPS_CLIENT_ID", "UPS_CLIENT_SECRET", "UPS_ACCOUNT_NUMBER",
  "UPS_SHIPPER_NAME", "UPS_SHIPPER_ADDRESS1", "UPS_SHIPPER_CITY",
  "UPS_SHIPPER_STATE", "UPS_SHIPPER_ZIP", "UPS_SHIPPER_COUNTRY", "UPS_SHIPPER_PHONE",
  "ZOOM_MEETING_LINK",
] as const;

export const OPTIONAL_PRODUCTION_VARIABLES = [
  "PORT", "UPS_SHIPPER_ADDRESS2", "UPS_DEFAULT_PACKAGE_WEIGHT_LBS", "EXPO_ACCESS_TOKEN",
  "STRIPE_PRICE_MINT_LIFT_GROUP_TRAINING", "STRIPE_PRICE_SUPPLEMENTAL",
  "STRIPE_PRICE_ADVANCED", "STRIPE_PRICE_PACKAGE_BUNDLE_1", "STRIPE_PRICE_PACKAGE_BUNDLE_2",
  "STRIPE_PRICE_SPECIAL_OFFER", "STRIPE_PRICE_OBSERVER", "PRODUCT_CATALOG_FILE",
] as const;

function placeholder(value: string): boolean {
  return /^(?:change[-_ ]?me|replace[-_ ]?me|supersecretkey|secret|password|example|placeholder|test|undefined|null|\*+|<[^>]*>)$/i.test(value)
    || /^(?:your[-_ ]|replace[-_ ]with[-_ ])/i.test(value);
}

function mailbox(value: string): boolean {
  const match = value.match(/^(?:[^<>\r\n]+<([^<>\r\n]+)>|([^<>\r\n]+))$/);
  return Boolean(match && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test((match[1] || match[2]).trim()));
}

function host(value: string): boolean {
  try {
    const url = new URL(`https://${value}`);
    return Boolean(url.hostname) && url.host === value.toLowerCase() && !url.port && url.pathname === "/" && !url.search && !url.hash && !url.username && !url.password;
  } catch { return false; }
}

export function validateProductionEnvironment(env: Environment): EnvironmentIssue[] {
  const issues: EnvironmentIssue[] = [];
  const invalid = new Set<string>();
  const issue = (variable: string, message: string) => {
    if (!invalid.has(variable)) {
      invalid.add(variable);
      issues.push({ variable, message });
    }
  };

  for (const name of [...REQUIRED_PRODUCTION_VARIABLES, ...OPTIONAL_PRODUCTION_VARIABLES]) {
    const value = env[name];
    if (value === undefined || value.trim() === "") {
      if ((REQUIRED_PRODUCTION_VARIABLES as readonly string[]).includes(name)) issue(name, "is required and must not be empty");
      continue;
    }
    if (value !== value.trim() || /[\r\n\0]/.test(value)) issue(name, "must not contain surrounding whitespace, line breaks, or null bytes");
    else if (placeholder(value)) issue(name, "must not contain a placeholder");
  }

  const check = (name: string, valid: (value: string) => boolean, message: string) => {
    const value = env[name];
    if (value && !invalid.has(name) && !valid(value)) issue(name, message);
  };
  check("NODE_ENV", value => value === "production", "must be production");
  check("DATABASE_URL", value => {
    try {
      const url = new URL(value);
      return ["postgres:", "postgresql:"].includes(url.protocol) && Boolean(url.hostname && url.username && url.password && url.pathname.length > 1)
        && !placeholder(decodeURIComponent(url.username)) && !placeholder(decodeURIComponent(url.password));
    } catch { return false; }
  }, "must be a PostgreSQL URL with a host, database name, and non-placeholder credentials");
  check("JWT_SECRET", value => Buffer.byteLength(value, "utf8") >= 32 && new Set(value).size >= 8
    && !/^(?:your[-_ ]|change[-_ ]?me|replace[-_ ]?me|supersecret)/i.test(value), "must be a strong secret of at least 32 bytes; generate it with openssl rand -hex 32");
  check("PORT", value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535, "must be an integer from 1 through 65535");
  check("PUBLIC_API_URL", value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password
        && url.pathname === "/" && !url.search && !url.hash
        && !["localhost", "[::1]", "0.0.0.0"].includes(url.hostname) && !url.hostname.endsWith(".localhost")
        && !/^127\./.test(url.hostname);
    } catch { return false; }
  }, "must be the public HTTPS API origin, without an /api path, credentials, query, or fragment");

  check("STRIPE_SECRET_KEY", value => /^(?:sk|rk)_live_[A-Za-z0-9]{16,}$/.test(value), "must be a live-mode Stripe secret or restricted key");
  check("STRIPE_PUBLISHABLE_KEY", value => /^pk_live_[A-Za-z0-9]{16,}$/.test(value), "must be a live-mode Stripe publishable key");
  check("STRIPE_WEBHOOK_SECRET", value => /^whsec_[A-Za-z0-9]{16,}$/.test(value), "must be a Stripe webhook signing secret");
  for (const name of OPTIONAL_PRODUCTION_VARIABLES.filter(name => name.startsWith("STRIPE_PRICE_"))) {
    check(name, value => /^price_[A-Za-z0-9]+$/.test(value), "must be a Stripe Price ID");
  }

  check("SMTP_HOST", host, "must be a hostname or IP address without a URL scheme, path, or port");
  check("SMTP_PORT", value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 65535 && Number(value) !== 465,
    "must be a valid STARTTLS/plain SMTP port; port 465 is unsupported by the current SMTP transport");
  check("EMAIL_FROM", mailbox, "must be an email address, optionally with a display name");
  check("UPS_ENV", value => value === "production", "must be production; other values select the UPS sandbox");
  check("UPS_ACCOUNT_NUMBER", value => /^[A-Za-z0-9]{6}$/.test(value), "must be a six-character UPS shipper account number");
  check("UPS_CLIENT_ID", value => !/\s/.test(value), "must not contain whitespace");
  check("UPS_CLIENT_SECRET", value => !/\s/.test(value), "must not contain whitespace");
  check("UPS_SHIPPER_STATE", value => /^[A-Z]{2}$/.test(value), "must be a two-letter uppercase state code");
  check("UPS_SHIPPER_ZIP", value => /^\d{5}(?:-\d{4})?$/.test(value), "must be a US ZIP code or ZIP+4");
  check("UPS_SHIPPER_COUNTRY", value => value === "US", "must be US for the current domestic shipping flow");
  check("UPS_SHIPPER_PHONE", value => /^[+\d(). -]+$/.test(value) && /^(?:1)?\d{10}$/.test(value.replace(/\D/g, "")),
    "must be a US phone number with ten digits, optionally prefixed with country code 1");
  check("UPS_DEFAULT_PACKAGE_WEIGHT_LBS", value => /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) && Number(value) > 0,
    "must be a positive finite weight in pounds");
  check("ZOOM_MEETING_LINK", value => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
    } catch { return false; }
  }, "must be a valid HTTPS meeting URL without embedded credentials");
  check("EXPO_ACCESS_TOKEN", value => !/\s/.test(value), "must not contain whitespace");
  check("PRODUCT_CATALOG_FILE", value => !/(?:^|[/\\])all_products_test\.json$/i.test(value), "must not select the test product catalog in production");
  return issues;
}

export function assertProductionEnvironment(env: Environment, loadedMode = env.NODE_ENV): void {
  const issues = validateProductionEnvironment(env);
  if (loadedMode !== "production" && !issues.some(issue => issue.variable === "NODE_ENV")) {
    issues.push({ variable: "NODE_ENV", message: "must be set to production before environment files are loaded" });
  }
  if (issues.length) {
    // Only fixed messages and known variable names may reach deployment logs.
    throw new Error(`Production environment validation failed:\n${issues.map(issue => `- ${issue.variable}: ${issue.message}`).join("\n")}`);
  }
}
