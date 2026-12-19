-- AlterTable
ALTER TABLE `AutomationRun` ADD COLUMN `eventId` CHAR(36) NULL,
    ADD COLUMN `nextStepAt` DATETIME(3) NULL,
    ADD COLUMN `workflowId` CHAR(36) NULL,
    MODIFY `status` ENUM('pending', 'running', 'succeeded', 'failed', 'skipped', 'waiting_approval', 'cancelled') NOT NULL DEFAULT 'pending';

-- AlterTable
ALTER TABLE `AutomationSetting` ADD COLUMN `pausedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `AutomationEvent` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `type` VARCHAR(48) NOT NULL,
    `subjectId` VARCHAR(64) NULL,
    `dedupeKey` VARCHAR(191) NOT NULL,
    `payload` JSON NOT NULL,
    `depth` INTEGER NOT NULL DEFAULT 0,
    `status` VARCHAR(16) NOT NULL DEFAULT 'pending',
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `occurredAt` DATETIME(3) NOT NULL,
    `dispatchedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AutomationEvent_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `AutomationEvent_businessId_createdAt_idx`(`businessId`, `createdAt`),
    UNIQUE INDEX `AutomationEvent_businessId_dedupeKey_key`(`businessId`, `dedupeKey`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AutomationStep` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `runId` CHAR(36) NOT NULL,
    `index` INTEGER NOT NULL,
    `action` VARCHAR(32) NOT NULL,
    `params` JSON NOT NULL,
    `status` ENUM('pending', 'running', 'succeeded', 'failed', 'skipped', 'waiting_approval', 'cancelled') NOT NULL DEFAULT 'pending',
    `scheduledFor` DATETIME(3) NOT NULL,
    `attempts` INTEGER NOT NULL DEFAULT 0,
    `inDoubt` BOOLEAN NOT NULL DEFAULT false,
    `summary` VARCHAR(255) NOT NULL DEFAULT '',
    `error` VARCHAR(1000) NULL,
    `output` JSON NULL,
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AutomationStep_status_scheduledFor_idx`(`status`, `scheduledFor`),
    INDEX `AutomationStep_businessId_status_idx`(`businessId`, `status`),
    UNIQUE INDEX `AutomationStep_runId_index_key`(`runId`, `index`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Workflow` (
    `id` CHAR(36) NOT NULL,
    `businessId` CHAR(36) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `templateKey` VARCHAR(64) NULL,
    `trigger` VARCHAR(48) NOT NULL,
    `definition` JSON NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT false,
    `pausedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Workflow_businessId_trigger_idx`(`businessId`, `trigger`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AutomationEvent` ADD CONSTRAINT `AutomationEvent_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AutomationStep` ADD CONSTRAINT `AutomationStep_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AutomationStep` ADD CONSTRAINT `AutomationStep_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `AutomationRun`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Workflow` ADD CONSTRAINT `Workflow_businessId_fkey` FOREIGN KEY (`businessId`) REFERENCES `Business`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
