import cron from 'node-cron';
import { query } from './db.js';
import { createExecutionRecord } from './executionService.js';
import { enqueueWorkflowRun } from './queue.js';
import { Workflow } from './workflowSchema.js';
import { normalizeWorkflow } from './workflowValidation.js';

type JobRecord = { task: cron.ScheduledTask; cron: string };

const jobs = new Map<string, JobRecord>();

const jobKey = (workflowId: string, nodeId: string) => `${workflowId}:${nodeId}`;

const scheduleNode = (workflowId: string, workflow: Workflow, cronExpr: string, nodeId: string) => {
  if (!cron.validate(cronExpr)) return;
  const key = jobKey(workflowId, nodeId);
  const existing = jobs.get(key);
  if (existing && existing.cron === cronExpr) {
    return;
  }
  if (existing) {
    existing.task.stop();
    jobs.delete(key);
  }

  const task = cron.schedule(cronExpr, async () => {
    try {
      const executionId = await createExecutionRecord(workflowId, workflow, {
        scheduleNodeId: nodeId,
        scheduledAt: new Date().toISOString(),
      });
      await enqueueWorkflowRun({ executionId, workflowId });
    } catch (err) {
      console.error(`Failed to enqueue scheduled run for workflow ${workflowId}`, err);
    }
  });

  jobs.set(key, { task, cron: cronExpr });
};

const pruneStaleJobs = (activeKeys: Set<string>) => {
  jobs.forEach((record, key) => {
    if (!activeKeys.has(key)) {
      record.task.stop();
      jobs.delete(key);
    }
  });
};

export const refreshSchedules = async () => {
  const activeKeys = new Set<string>();
  const { rows } = await query<{ id: string; data: Workflow; active: boolean }>(
    'SELECT id, data, COALESCE(data->>\'active\', \'false\')::boolean as active FROM workflows',
  );

  rows.forEach((row) => {
    if (!row.active) return;
    const workflow = normalizeWorkflow(row.data);
    workflow.nodes
      .filter((node) => node.type === 'schedule')
      .forEach((node) => {
        const cronExpr = typeof node.parameters?.cron === 'string' ? node.parameters.cron : undefined;
        if (!cronExpr) return;
        const key = jobKey(row.id, node.id);
        activeKeys.add(key);
        scheduleNode(row.id, workflow, cronExpr, node.id);
      });
  });

  pruneStaleJobs(activeKeys);
};

export const startScheduler = async () => {
  try {
    await refreshSchedules();
  } catch (err) {
    console.error('Failed to load schedules on startup', err);
  }
  setInterval(() => {
    refreshSchedules().catch((err) => console.error('Failed to refresh schedules', err));
  }, 60_000);
};
