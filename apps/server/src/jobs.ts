import { PgBoss } from "pg-boss";

type Logger = { error(data: object, message: string): void };

/** One independent worker pool per registration. A failed area can fall back on its own. */
export function createBackgroundJobs(
  config: { DATABASE_URL: string; BACKGROUND_JOBS: boolean },
  log: Logger,
  createBoss = () => new PgBoss({ connectionString: config.DATABASE_URL }),
) {
  const cleanups: (() => Promise<void> | void)[] = [];
  return {
    async register<T>(
      area: string,
      setup: (boss: PgBoss) => Promise<T>,
      inProcess: (scheduled: boolean, onStop: (cleanup: () => void) => void) => T,
    ): Promise<T> {
      const onStop = (cleanup: () => void) => cleanups.push(cleanup);
      if (!config.BACKGROUND_JOBS) return inProcess(false, onStop);
      let boss: PgBoss | undefined;
      try {
        boss = createBoss();
        boss.on("error", (error) => log.error({ area, error }, "pg-boss error"));
        await boss.start();
        const api = await setup(boss);
        const worker = boss;
        cleanups.push(() => worker.stop({ graceful: true, timeout: 10_000 }));
        return api;
      } catch (error) {
        log.error({ area, error }, "job startup failed, running in-process");
        // Registration can fail after workers have already started.
        await boss?.stop({ graceful: false });
        return inProcess(true, onStop);
      }
    },
    async stop() {
      // Stop producers before the queues they depend on.
      for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    },
  };
}
