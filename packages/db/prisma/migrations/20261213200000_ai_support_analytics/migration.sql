-- Phase 5: AI assistant, customer support, business analytics. Additive only: new tables and columns,
-- new knowledge kinds, and knowledge text enlarged from TEXT to MEDIUMTEXT. Nothing is removed.
-- AlterTable
ALTER TABLE `AiUsage` ADD COLUMN `cachedTokens` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `costUsd` DECIMAL(12, 6) NULL,
    ADD COLUMN `error` VARCHAR(300) NULL,
    ADD COLUMN `errorKind` VARCHAR(16) NULL,
    ADD COLUMN `fallback` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `latencyMs` INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN `ok` BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE `Channel` ADD COLUMN `lastActivityAt` DATETIME(3) NULL,
    ADD COLUMN `lastError` VARCHAR(300) NULL,
    ADD COLUMN `pairing` JSON NULL;

-- AlterTable
ALTER TABLE `Conversation` ADD COLUMN `awaiting` JSON NULL,
    ADD COLUMN `draft` JSON NULL,
    ADD COLUMN `handoverAt` DATETIME(3) NULL,
    ADD COLUMN `handoverReason` VARCHAR(300) NULL,
    ADD COLUMN `modeSetBy` VARCHAR(8) NOT NULL DEFAULT 'settings';

-- AlterTable
ALTER TABLE `KnowledgeItem` ADD COLUMN `enabled` BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN `fileName` VARCHAR(191) NULL,
    ADD COLUMN `source` VARCHAR(16) NOT NULL DEFAULT 'manual',
    MODIFY `kind` ENUM('business', 'faq', 'policy', 'shipping', 'payment', 'product', 'support', 'document') NOT NULL,
    MODIFY `content` MEDIUMTEXT NOT NULL;

-- AlterTable
ALTER TABLE `Message` ADD COLUMN `error` VARCHAR(300) NULL;

-- AlterTable
ALTER TABLE `Order` ADD COLUMN `refunded` DECIMAL(14, 2) NULL,
    ADD COLUMN `tax` DECIMAL(14, 2) NULL;

-- AlterTable
ALTER TABLE `OrderItem` ADD COLUMN `currentQuantity` INTEGER NULL;

-- AlterTable
ALTER TABLE `Product` ADD COLUMN `description` TEXT NULL,
    ADD COLUMN `productType` VARCHAR(120) NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE `Variant` ADD COLUMN `ownerCost` DECIMAL(14, 2) NULL;

-- CreateTable
CREATE TABLE `AssistantThread` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `userId` CHAR(36) NOT NULL,
    `title` VARCHAR(120) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AssistantThread_businessId_userId_updatedAt_idx`(`businessId`, `userId`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssistantMessage` (
    `id` CHAR(36) NOT NULL,
    `threadId` CHAR(36) NOT NULL,
    `role` VARCHAR(16) NOT NULL,
    `text` TEXT NOT NULL,
    `data` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AssistantMessage_threadId_createdAt_idx`(`threadId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Report` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `kind` VARCHAR(16) NOT NULL,
    `title` VARCHAR(160) NOT NULL,
    `fromDay` DATE NOT NULL,
    `toDay` DATE NOT NULL,
    `data` JSON NOT NULL,
    `createdBy` VARCHAR(16) NOT NULL DEFAULT 'owner',
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Report_businessId_kind_createdAt_idx`(`businessId`, `kind`, `createdAt`),
    INDEX `Report_businessId_createdAt_idx`(`businessId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `WorkerRequest` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `payload` JSON NOT NULL,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `result` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `finishedAt` DATETIME(3) NULL,

    INDEX `WorkerRequest_status_createdAt_idx`(`status`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Expense` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `label` VARCHAR(120) NOT NULL,
    `category` VARCHAR(32) NOT NULL,
    `amount` DECIMAL(14, 2) NOT NULL,
    `repeats` VARCHAR(8) NOT NULL DEFAULT 'once',
    `startsOn` DATE NOT NULL,
    `endsOn` DATE NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Expense_businessId_startsOn_idx`(`businessId`, `startsOn`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `AiUsage_businessId_ok_createdAt_idx` ON `AiUsage`(`businessId`, `ok`, `createdAt`);

-- CreateIndex
CREATE INDEX `Conversation_businessId_needsHuman_status_idx` ON `Conversation`(`businessId`, `needsHuman`, `status`);

-- CreateIndex
CREATE INDEX `Message_businessId_direction_createdAt_idx` ON `Message`(`businessId`, `direction`, `createdAt`);

-- AddForeignKey
ALTER TABLE `AssistantThread` ADD CONSTRAINT `AssistantThread_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantThread` ADD CONSTRAINT `AssistantThread_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssistantMessage` ADD CONSTRAINT `AssistantMessage_threadId_fkey` FOREIGN KEY (`threadId`) REFERENCES `AssistantThread`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Report` ADD CONSTRAINT `Report_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `WorkerRequest` ADD CONSTRAINT `WorkerRequest_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Expense` ADD CONSTRAINT `Expense_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

