-- AlterTable: observação fixa do cliente, usada para pré-preencher a observação do pedido.
ALTER TABLE `Client` ADD COLUMN `observation` TEXT NULL;
