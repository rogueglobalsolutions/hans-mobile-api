import { ENVIRONMENT_MODE } from "../config/env";
import { assertProductionEnvironment } from "../services/productionEnvironment";

try {
  assertProductionEnvironment(process.env, ENVIRONMENT_MODE);
  console.log("Production environment validation passed. No secret values or external requests were logged.");
} catch (error) {
  console.error(error instanceof Error ? error.message : "Production environment validation failed.");
  process.exitCode = 1;
}
