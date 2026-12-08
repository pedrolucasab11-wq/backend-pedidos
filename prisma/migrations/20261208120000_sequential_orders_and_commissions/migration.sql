-- Numeração sequencial de pedidos por vendedor (0001, 0002, ...) e tabela de
-- comissões por fábrica.

-- AlterTable
ALTER TABLE `Seller` ADD COLUMN `orderCounter` INTEGER NOT NULL DEFAULT 0;
ALTER TABLE `Order` ADD COLUMN `orderSeq` INTEGER NOT NULL DEFAULT 0;

-- Backfill: numera os pedidos já existentes de cada vendedor na ordem de criação
-- (menor id = mais antigo). Tabela temporária evita o erro 1093 do MySQL
-- (atualizar a mesma tabela que é lida na subquery).
CREATE TEMPORARY TABLE `_order_seq` AS
SELECT o1.id AS order_id, COUNT(*) AS seq
FROM `Order` o1
JOIN `Order` o2 ON o2.sellerId = o1.sellerId AND o2.id <= o1.id
GROUP BY o1.id;

UPDATE `Order` o
JOIN `_order_seq` s ON s.order_id = o.id
SET o.orderSeq = s.seq;

DROP TEMPORARY TABLE `_order_seq`;

-- Os pedidos antigos passam a usar o novo formato de número (ex: PED-260827-4821 -> 0001).
UPDATE `Order`
SET `orderNumber` = IF(`orderSeq` < 10000, LPAD(`orderSeq`, 4, '0'), CAST(`orderSeq` AS CHAR));

-- O contador de cada vendedor continua a partir do último número emitido.
UPDATE `Seller` s
SET s.`orderCounter` = COALESCE((SELECT MAX(o.`orderSeq`) FROM `Order` o WHERE o.`sellerId` = s.`id`), 0);

-- CreateIndex
CREATE UNIQUE INDEX `Order_sellerId_orderSeq_key` ON `Order`(`sellerId`, `orderSeq`);

-- CreateTable
CREATE TABLE `Commission` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sellerId` INTEGER NOT NULL,
    `factoryId` INTEGER NOT NULL,
    `percentage` DOUBLE NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Commission_sellerId_factoryId_key`(`sellerId`, `factoryId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Commission` ADD CONSTRAINT `Commission_sellerId_fkey` FOREIGN KEY (`sellerId`) REFERENCES `Seller`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Commission` ADD CONSTRAINT `Commission_factoryId_fkey` FOREIGN KEY (`factoryId`) REFERENCES `Factory`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
