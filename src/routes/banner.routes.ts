import { Router } from "express";
import * as bannerController from "../controllers/banner.controller";

/** Public: the live banners for the web store home or the app home. No sign-in needed. */
const router = Router();

router.get("/", bannerController.listLive);

export default router;
