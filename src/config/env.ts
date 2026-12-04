import path from "path";
import dotenv from "dotenv";

export const ENVIRONMENT_MODE = process.env.NODE_ENV || "development";
const cwd = process.cwd();

// Load the most specific env first so values are not overwritten by fallbacks.
dotenv.config({ path: path.join(cwd, `.env.${ENVIRONMENT_MODE}.local`), quiet: true });
dotenv.config({ path: path.join(cwd, `.env.${ENVIRONMENT_MODE}`), quiet: true });
dotenv.config({ path: path.join(cwd, ".env.local"), quiet: true });
dotenv.config({ path: path.join(cwd, ".env"), quiet: true });
