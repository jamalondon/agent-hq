-- v1.1: chat messages can be about a kanban card and carry attached files.
ALTER TABLE "ChatMessage" ADD COLUMN "topicTaskId" TEXT,
ADD COLUMN "topicBoard" TEXT,
ADD COLUMN "topicTitle" TEXT,
ADD COLUMN "attachments" JSONB NOT NULL DEFAULT '[]';

CREATE INDEX "ChatMessage_agent_topicTaskId_id_idx" ON "ChatMessage"("agent", "topicTaskId", "id");
