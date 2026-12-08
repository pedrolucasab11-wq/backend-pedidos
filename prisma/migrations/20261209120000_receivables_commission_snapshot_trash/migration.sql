-- Meta mensal do vendedor, percentual de comissão congelado por pedido,
-- comissão recebida, lixeira de pedidos e parcelas a receber.

-- AlterTable
ALTER TABLE `Seller` ADD COLUMN `monthlyGoal` DOUBLE NULL;

-- AlterTable
ALTER TABLE `Order`
    ADD COLUMN `commissionPercent` DOUBLE NULL,
    ADD COLUMN `commissionPaidAt` DATETIME(3) NULL,
    ADD COLUMN `deletedAt` DATETIME(3) NULL;

-- Pedidos já existentes ficam com o percentual de comissão vigente hoje para a
-- fábrica (a partir de agora, mudar o percentual não altera esses pedidos).
UPDATE `Order` o
JOIN `Commission` c ON c.sellerId = o.sellerId AND c.factoryId = o.factoryId
SET o.commissionPercent = c.percentage;

-- CreateTable
CREATE TABLE `OrderInstallment` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `orderId` INTEGER NOT NULL,
    `number` INTEGER NOT NULL,
    `dueDate` DATETIME(3) NOT NULL,
    `amount` DOUBLE NOT NULL,
    `paidAt` DATETIME(3) NULL,

    INDEX `OrderInstallment_orderId_idx`(`orderId`),
    INDEX `OrderInstallment_dueDate_idx`(`dueDate`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `OrderInstallment` ADD CONSTRAINT `OrderInstallment_orderId_fkey` FOREIGN KEY (`orderId`) REFERENCES `Order`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
