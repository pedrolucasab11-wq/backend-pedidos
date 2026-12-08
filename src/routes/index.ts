import { Router } from "express";
import factoryRoutes from "./factory";
import clientRoutes from "./client";
import productRoutes from "./product";
import orderRoutes from "./order";
import commissionRoutes from "./commission";

const router = Router();

router.use("/factories", factoryRoutes);
router.use("/clients", clientRoutes);
router.use("/products", productRoutes);
router.use("/orders", orderRoutes);
router.use("/commissions", commissionRoutes);

export default router;
