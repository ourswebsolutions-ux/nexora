-- AlterTable
ALTER TABLE `Credential` ADD COLUMN `expiresAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Fulfillment` MODIFY `status` ENUM('unfulfilled', 'label_created', 'fulfilled', 'in_transit', 'delivered', 'returned') NOT NULL;

-- AlterTable
ALTER TABLE `Integration` ADD COLUMN `checkedAt` DATETIME(3) NULL,
    ADD COLUMN `meta` JSON NULL;

-- AlterTable
ALTER TABLE `Order` ADD COLUMN `cancelledAt` DATETIME(3) NULL,
    ADD COLUMN `customerName` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `email` VARCHAR(191) NULL,
    ADD COLUMN `financialStatus` VARCHAR(32) NOT NULL DEFAULT '',
    ADD COLUMN `isTest` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `itemsCount` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `phone` VARCHAR(32) NULL,
    ADD COLUMN `shopifyUpdatedAt` DATETIME(3) NULL,
    MODIFY `fulfillment` ENUM('unfulfilled', 'label_created', 'fulfilled', 'in_transit', 'delivered', 'returned') NOT NULL DEFAULT 'unfulfilled';

-- AlterTable
ALTER TABLE `Product` ADD COLUMN `shopifyUpdatedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Store` ADD COLUMN `name` VARCHAR(191) NOT NULL DEFAULT '',
    ADD COLUMN `timezone` VARCHAR(64) NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE `Variant` ADD COLUMN `inventoryItemId` VARCHAR(32) NULL;

-- CreateTable
CREATE TABLE `IntegrationLog` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `action` VARCHAR(64) NOT NULL,
    `ok` BOOLEAN NOT NULL,
    `httpStatus` SMALLINT NULL,
    `durationMs` INTEGER NOT NULL,
    `message` VARCHAR(500) NOT NULL DEFAULT '',
    `at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `IntegrationLog_businessId_kind_at_idx`(`businessId`, `kind`, `at`),
    INDEX `IntegrationLog_at_idx`(`at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WebhookEvent` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NULL,
    `provider` VARCHAR(16) NOT NULL,
    `topic` VARCHAR(64) NOT NULL,
    `dedupeKey` VARCHAR(191) NOT NULL,
    `status` ENUM('received', 'processed', 'failed', 'ignored') NOT NULL DEFAULT 'received',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `payload` JSON NOT NULL,
    `error` VARCHAR(1000) NULL,
    `receivedAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `processedAt` DATETIME(3) NULL,

    INDEX `WebhookEvent_status_receivedAt_idx`(`status`, `receivedAt`),
    INDEX `WebhookEvent_businessId_receivedAt_idx`(`businessId`, `receivedAt`),
    UNIQUE INDEX `WebhookEvent_provider_dedupeKey_key`(`provider`, `dedupeKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `Variant_inventoryItemId_idx` ON `Variant`(`inventoryItemId`);

-- AddForeignKey
ALTER TABLE `IntegrationLog` ADD CONSTRAINT `IntegrationLog_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `WebhookEvent` ADD CONSTRAINT `WebhookEvent_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

