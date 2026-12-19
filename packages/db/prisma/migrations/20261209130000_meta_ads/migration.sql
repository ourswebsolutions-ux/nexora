-- AlterTable
ALTER TABLE `Campaign` ADD COLUMN `budgetLevel` VARCHAR(8) NOT NULL DEFAULT 'campaign',
    ADD COLUMN `createdByNexora` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `effectiveStatus` VARCHAR(32) NOT NULL DEFAULT '',
    ADD COLUMN `lifetimeBudget` DECIMAL(14, 2) NULL,
    ADD COLUMN `metaStatus` VARCHAR(16) NOT NULL DEFAULT '',
    ADD COLUMN `startTime` DATETIME(3) NULL,
    ADD COLUMN `stopTime` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `MediaAsset` ADD COLUMN `metaAccountId` VARCHAR(32) NULL,
    ADD COLUMN `metaImageHash` VARCHAR(64) NULL,
    ADD COLUMN `metaVideoId` VARCHAR(32) NULL,
    ADD COLUMN `name` VARCHAR(191) NOT NULL DEFAULT '';

-- AlterTable
ALTER TABLE `MetaAdAccount` ADD COLUMN `accountStatus` INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN `syncedAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `Product` ADD COLUMN `handle` VARCHAR(255) NULL,
    ADD COLUMN `url` VARCHAR(500) NULL;

-- AlterTable
ALTER TABLE `Store` ADD COLUMN `url` VARCHAR(255) NOT NULL DEFAULT '';

