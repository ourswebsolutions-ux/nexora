import { Job } from 'sidequest'
import { jobRuntime } from './runtime'

/** Does one thing the api asked the worker for (linked WhatsApp phones). Never repeated by the queue. */
export class WorkerRequestJob extends Job {
  async run(id: string): Promise<{ status: string }> {
    const { WorkerRequestsService } = await import('../worker-requests.service')
    return jobRuntime().get(WorkerRequestsService).run(id)
  }
}
