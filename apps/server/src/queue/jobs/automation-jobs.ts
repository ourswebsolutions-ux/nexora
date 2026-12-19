import { Job } from 'sidequest'
import { jobRuntime } from './runtime'

/**
 * Automation jobs (Phase 4). The engine is loaded when the job runs, not when this file loads:
 * the engine itself queues these jobs, and a static import both ways would be a cycle.
 */
const engine = async () => jobRuntime().get((await import('../../automations/engine.service')).AutomationEngine)

/** Matches one automation event against the owner's automations and workflows. */
export class AutomationDispatchJob extends Job {
  async run(eventId: string): Promise<{ status: string; runs: number }> {
    return (await engine()).dispatch(eventId)
  }
}

/** Runs one planned automation step (at most once; see AutomationEngine.runStep). */
export class AutomationStepJob extends Job {
  async run(stepId: string): Promise<{ status: string }> {
    return { status: await (await engine()).runStep(stepId) }
  }
}

/** Every minute: schedules, connection problems, interrupted steps, events and steps that are due. */
export class AutomationsTickJob extends Job {
  async run(): Promise<Record<string, number>> {
    return (await engine()).tick()
  }
}
