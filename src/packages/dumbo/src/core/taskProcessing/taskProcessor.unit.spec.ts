import assert from 'assert';
import { AsyncLocalStorage } from 'node:async_hooks';
import { beforeEach, describe, it } from 'vitest';
import { DumboError } from '../errors';
import {
  collectGarbage,
  heapUsedAfterCollecting,
  retainedIndexes,
} from '../testing/garbageCollection.testHelpers';
import { Clock } from './clock';
import { taskProcessor, type Task, type TaskProcessor } from './taskProcessor';

describe('TaskProcessor', () => {
  let processor: TaskProcessor;

  beforeEach(() => {
    processor = taskProcessor({
      maxActiveTasks: 2,
      maxQueueSize: 3,
    });
  });

  it('should enqueue and process a task', async () => {
    const task: Task<string> = ({ release }: { release: () => void }) => {
      release();
      return Promise.resolve('Task should be processed successfully');
    };
    const result = await processor.enqueue(task);

    assert.ok(result, 'Task should be processed successfully');
  });

  it('starts an idle task before enqueue returns', async () => {
    // Given
    let taskStarted = false;

    // When
    const taskResult = processor.enqueue(() => {
      taskStarted = true;
      return Promise.resolve();
    });

    // Then
    assert.strictEqual(taskStarted, true);
    await taskResult;
  });

  describe.each([
    { runningCaller: 'a caller without context', runningContext: undefined },
    { runningCaller: 'another caller', runningContext: 'running caller' },
  ])(
    'when the running task belongs to $runningCaller',
    ({ runningContext }) => {
      it('runs queued work in its own caller context after the running task finishes', async () => {
        // Given
        const callerContext = new AsyncLocalStorage<string | undefined>();
        const singleTaskProcessor = taskProcessor({
          maxActiveTasks: 1,
          maxQueueSize: 10,
        });
        const finishRunningTask = Promise.withResolvers<void>();
        const runningTask = callerContext.run(runningContext, () =>
          singleTaskProcessor.enqueue(() => finishRunningTask.promise),
        );

        try {
          // When
          const queuedTask = callerContext.run('queued caller', () =>
            singleTaskProcessor.enqueue(async () => {
              const contextBeforeAwait = callerContext.getStore();
              await Promise.resolve();
              return {
                contextBeforeAwait,
                contextAfterAwait: callerContext.getStore(),
              };
            }),
          );
          finishRunningTask.resolve();
          const observedContext = await queuedTask;

          // Then
          assert.deepStrictEqual(observedContext, {
            contextBeforeAwait: 'queued caller',
            contextAfterAwait: 'queued caller',
          });
        } finally {
          finishRunningTask.resolve();
          await runningTask;
          await singleTaskProcessor.stop();
          callerContext.disable();
        }
      });

      it('runs queued work in its own caller context after a manually held slot is released', async () => {
        // Given
        const callerContext = new AsyncLocalStorage<string | undefined>();
        const singleTaskProcessor = taskProcessor({
          maxActiveTasks: 1,
          maxQueueSize: 10,
        });
        const releaseHeldSlot = await callerContext.run(runningContext, () =>
          singleTaskProcessor.enqueue(
            ({ release }) => Promise.resolve(release),
            { releaseMode: 'manual' },
          ),
        );

        try {
          // When
          const queuedTask = callerContext.run('queued caller', () =>
            singleTaskProcessor.enqueue(async () => {
              const contextBeforeAwait = callerContext.getStore();
              await Promise.resolve();
              return {
                contextBeforeAwait,
                contextAfterAwait: callerContext.getStore(),
              };
            }),
          );
          releaseHeldSlot();
          const observedContext = await queuedTask;

          // Then
          assert.deepStrictEqual(observedContext, {
            contextBeforeAwait: 'queued caller',
            contextAfterAwait: 'queued caller',
          });
        } finally {
          releaseHeldSlot();
          await singleTaskProcessor.stop();
          callerContext.disable();
        }
      });
    },
  );

  it('does not inherit the running caller context when queued without a caller context', async () => {
    // Given
    const callerContext = new AsyncLocalStorage<string>();
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const finishRunningTask = Promise.withResolvers<void>();
    const runningTask = callerContext.run('running caller', () =>
      singleTaskProcessor.enqueue(() => finishRunningTask.promise),
    );

    try {
      // When
      const queuedTask = singleTaskProcessor.enqueue(async () => {
        const contextBeforeAwait = callerContext.getStore();
        await Promise.resolve();
        return {
          contextBeforeAwait,
          contextAfterAwait: callerContext.getStore(),
        };
      });
      finishRunningTask.resolve();
      const observedContext = await queuedTask;

      // Then
      assert.deepStrictEqual(observedContext, {
        contextBeforeAwait: undefined,
        contextAfterAwait: undefined,
      });
    } finally {
      finishRunningTask.resolve();
      await runningTask;
      await singleTaskProcessor.stop();
      callerContext.disable();
    }
  });

  it('runs queued work in its own caller context after another task in its group finishes', async () => {
    // Given
    const callerContext = new AsyncLocalStorage<string>();
    const groupedProcessor = taskProcessor({
      maxActiveTasks: 2,
      maxQueueSize: 10,
    });
    const finishGroupTask = Promise.withResolvers<void>();
    const runningGroupTask = callerContext.run('running caller', () =>
      groupedProcessor.enqueue(() => finishGroupTask.promise, {
        taskGroupId: 'account',
      }),
    );

    try {
      // When
      const queuedGroupTask = callerContext.run('queued caller', () =>
        groupedProcessor.enqueue(
          () => Promise.resolve(callerContext.getStore()),
          { taskGroupId: 'account' },
        ),
      );
      finishGroupTask.resolve();
      const observedContext = await queuedGroupTask;

      // Then
      assert.strictEqual(observedContext, 'queued caller');
    } finally {
      finishGroupTask.resolve();
      await runningGroupTask;
      await groupedProcessor.stop();
      callerContext.disable();
    }
  });

  it('does not run a dispatched task if its caller aborts before the callback starts', async () => {
    // Given
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const releaseHeldSlot = await singleTaskProcessor.enqueue(
      ({ release }) => Promise.resolve(release),
      { releaseMode: 'manual' },
    );
    const controller = new AbortController();
    const cancellationReason = new Error('caller left');
    let queuedTaskStarted = false;
    const queuedTask = singleTaskProcessor.enqueue(
      () => {
        queuedTaskStarted = true;
        return Promise.resolve();
      },
      { abort: { signal: controller.signal } },
    );

    // When
    releaseHeldSlot();
    queueMicrotask(() => controller.abort(cancellationReason));

    // Then
    await assert.rejects(queuedTask, cancellationReason);
    await singleTaskProcessor.waitForEndOfProcessing();
    assert.strictEqual(queuedTaskStarted, false);
  });

  it('does not run a dispatched task if the processor stops before the callback starts', async () => {
    // Given
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const releaseHeldSlot = await singleTaskProcessor.enqueue(
      ({ release }) => Promise.resolve(release),
      { releaseMode: 'manual' },
    );
    let queuedTaskStarted = false;
    const queuedTask = singleTaskProcessor.enqueue(() => {
      queuedTaskStarted = true;
      return Promise.resolve();
    });

    // When
    releaseHeldSlot();
    queueMicrotask(() => {
      void singleTaskProcessor.stop({ force: true });
    });

    // Then
    await assert.rejects(queuedTask, /TaskProcessor has been stopped/);
    await singleTaskProcessor.waitForEndOfProcessing();
    assert.strictEqual(queuedTaskStarted, false);
  });

  it('should process multiple tasks concurrently', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 100)); // Simulate task work
        taskResults.push('Task 1 completed');
        release();
      }),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        taskResults.push('Task 2 completed');
        release();
      }),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults,
      ['Task 1 completed', 'Task 2 completed'],
      'All tasks should be processed concurrently',
    );
  });

  it('should process queued tasks once active tasks are completed', async () => {
    const tasks: string[] = [];

    // Enqueue 2 active tasks
    const task1 = processor.enqueue(async ({ release }) => {
      await new Promise((resolve) => setTimeout(resolve, 200)); // Simulate task work
      tasks.push('Task 1 completed');
      release();
    });

    const task2 = processor.enqueue(async ({ release }) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      tasks.push('Task 2 completed');
      release();
    });

    // Enqueue a queued task, should only process after one of the above tasks finishes
    const queuedTask = processor.enqueue(({ release }) => {
      tasks.push('Queued Task completed');
      release();
      return Promise.resolve();
    });

    await Promise.all([task1, task2, queuedTask]);

    const expected = [
      'Task 1 completed',
      'Task 2 completed',
      'Queued Task completed',
    ];

    assert.ok(
      tasks.every((task) => expected.includes(task)),
      'Queued task should be processed after active tasks are completed',
    );
  });

  it('should process tasks in FIFO order without taskGroupId', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(async ({ release }) => {
        taskResults.push('Task 1 completed');
        release();
        return Promise.resolve();
      }),
      processor.enqueue(async ({ release }) => {
        taskResults.push('Task 2 completed');
        release();
        return Promise.resolve();
      }),
      processor.enqueue(async ({ release }) => {
        taskResults.push('Task 3 completed');
        release();
        return Promise.resolve();
      }),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults,
      ['Task 1 completed', 'Task 2 completed', 'Task 3 completed'],
      'Tasks should be processed in FIFO order',
    );
  });

  it('should process tasks with taskGroupId sequentially', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          taskResults.push('Group 1 - Task 1');
          release();
          return Promise.resolve();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          taskResults.push('Group 1 - Task 2');
          release();
          return Promise.resolve();
        },
        { taskGroupId: 'group1' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults,
      ['Group 1 - Task 1', 'Group 1 - Task 2'],
      'Tasks with the same taskGroupId should be processed sequentially',
    );
  });

  it('should process tasks from different taskGroupIds concurrently', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 100)); // Simulate work
          taskResults.push('Group 1 - Task 1');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 100));
          taskResults.push('Group 2 - Task 1');
          release();
        },
        { taskGroupId: 'group2' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults.sort(), // Sorting because concurrent order may vary
      ['Group 1 - Task 1', 'Group 2 - Task 1'],
      'Tasks with different taskGroupIds should be processed concurrently',
    );
  });

  it('should process ungrouped tasks concurrently with grouped tasks', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 100)); // Simulate work
          taskResults.push('Grouped Task');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        taskResults.push('Ungrouped Task');
        release();
      }),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults.sort(),
      ['Grouped Task', 'Ungrouped Task'],
      'Ungrouped tasks should be processed concurrently with grouped tasks',
    );
  });

  it('should respect queue size limit and reject tasks when exceeded', async () => {
    const tasks = [
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
      // 5 + 1
      processor.enqueue(({ release }) => {
        release();
        return Promise.resolve();
      }),
    ];

    await assert.rejects(
      () => Promise.all(tasks),
      /Too many pending tasks/,
      'Should reject tasks when queue size is exceeded',
    );
  });

  it('should process tasks from blocked groups in FIFO order after unblocking', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          taskResults.push('Group 1 - Task 1');
          await new Promise((resolve) => setTimeout(resolve, 200));
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          taskResults.push('Group 1 - Task 2');
          release();
          return Promise.resolve();
        },
        { taskGroupId: 'group1' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults,
      ['Group 1 - Task 1', 'Group 1 - Task 2'],
      'Tasks from a blocked group should be processed in FIFO order after unblocking',
    );
  });

  // with delays

  it('should process tasks in strict FIFO order without taskGroupId', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 50)); // Delay to simulate processing
        taskResults.push('Task 1 completed');
        release();
      }),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        taskResults.push('Task 2 completed');
        release();
      }),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        taskResults.push('Task 3 completed');
        release();
      }),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(
      taskResults,
      ['Task 1 completed', 'Task 2 completed', 'Task 3 completed'],
      'Tasks should be processed in strict FIFO order without taskGroupId',
    );
  });

  it('should process tasks with taskGroupId in strict FIFO order within the group', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 20)); // Simulate work
          taskResults.push('Group 1 - Task 1');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 10));
          taskResults.push('Group 1 - Task 2');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          taskResults.push('Group 2 - Task 1');
          release();
        },
        { taskGroupId: 'group2' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(taskResults, [
      'Group 1 - Task 1',
      'Group 1 - Task 2',
      'Group 2 - Task 1',
    ]);
  });

  it('should delay tasks from the same taskGroupId but allow other groups to process', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50)); // Simulate longer work
          taskResults.push('Group 1 - Task 1');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          taskResults.push('Group 2 - Task 1');
          release();
        },
        { taskGroupId: 'group2' },
      ),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          taskResults.push('Group 1 - Task 2');
          release();
        },
        { taskGroupId: 'group1' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(taskResults, [
      'Group 1 - Task 1',
      'Group 2 - Task 1',
      'Group 1 - Task 2',
    ]);
  });

  it('should ensure ungrouped tasks interleave with grouped tasks based on availability', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50)); // Simulate longer work
          taskResults.push('Group 1 - Task 1');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        taskResults.push('Ungrouped Task 1');
        release();
      }),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          taskResults.push('Group 1 - Task 2');
          release();
        },
        { taskGroupId: 'group1' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(taskResults, [
      'Group 1 - Task 1',
      'Ungrouped Task 1',
      'Group 1 - Task 2',
    ]);
  });

  it('should ensure blocked tasks from an active group are eventually processed', async () => {
    const taskResults: string[] = [];
    const tasks = [
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 100)); // Simulate work
          taskResults.push('Group 1 - Task 1');
          release();
        },
        { taskGroupId: 'group1' },
      ),
      processor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        taskResults.push('Ungrouped Task');
        release();
      }),
      processor.enqueue(
        async ({ release }) => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          taskResults.push('Group 1 - Task 2');
          release();
        },
        { taskGroupId: 'group1' },
      ),
    ];

    await Promise.all(tasks);

    assert.deepStrictEqual(taskResults, [
      'Ungrouped Task',
      'Group 1 - Task 1',
      'Group 1 - Task 2',
    ]);
  });

  it('rejects queued tasks on stop without orphaning promises', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });

    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    const queuedTask = singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('queued');
    });

    const stopPromise = singleTaskProcessor.stop();

    await assert.rejects(queuedTask, /TaskProcessor has been stopped/);

    releaseActiveTask();
    await stopPromise;
    await assert.doesNotReject(activeTask);
  });

  it('rejects queued tasks immediately on force stop', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });
    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    const queuedTask = singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('queued');
    });

    await singleTaskProcessor.stop({ force: true });

    await assert.rejects(queuedTask, /TaskProcessor has been stopped/);
    releaseActiveTask();
    await assert.doesNotReject(activeTask);
  });

  it('lets already started work run beyond the queue idle timeout', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
      maxTaskIdleTime: 10,
    });

    await assert.doesNotReject(() =>
      singleTaskProcessor.enqueue(async ({ release }) => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        release();
        return 'active';
      }),
    );
  });

  it('does not start waiting work after the caller has timed out', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
      maxTaskIdleTime: 10,
    });

    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });
    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    let queuedTaskRan = false;
    const queuedTask = singleTaskProcessor.enqueue(({ release }) => {
      queuedTaskRan = true;
      release();
      return Promise.resolve('queued');
    });

    await assert.rejects(queuedTask, (error) => {
      assert.ok(error instanceof DumboError);
      assert.strictEqual(
        error.message,
        'Task was not started within the maximum waiting time',
      );
      return true;
    });

    releaseActiveTask();
    await activeTask;
    await singleTaskProcessor.waitForEndOfProcessing();

    assert.strictEqual(queuedTaskRan, false);
  });

  it('does not start waiting work whose timeout elapsed before the scheduler ran', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
      maxTaskIdleTime: 10,
    });

    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await Promise.resolve();
      blockEventLoopFor(30);
      release();
      return 'active';
    });

    let queuedTaskRan = false;
    const queuedTask = singleTaskProcessor.enqueue(({ release }) => {
      queuedTaskRan = true;
      release();
      return Promise.resolve('queued');
    });

    assert.strictEqual(await activeTask, 'active');
    await assert.rejects(
      queuedTask,
      /Task was not started within the maximum waiting time/,
    );
    assert.strictEqual(queuedTaskRan, false);
  });

  it('continues with the next waiting task after a timed out task is skipped', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
      maxTaskIdleTime: 10,
    });
    const activeTaskCanFinish = Promise.withResolvers<void>();

    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish.promise;
      release();
      return 'active';
    });

    let timedOutTaskRan = false;
    const timedOutTask = singleTaskProcessor.enqueue(({ release }) => {
      timedOutTaskRan = true;
      release();
      return Promise.resolve('timed out');
    });

    blockEventLoopFor(30);

    let nextTaskRan = false;
    const nextTask = singleTaskProcessor.enqueue(({ release }) => {
      nextTaskRan = true;
      release();
      return Promise.resolve('next');
    });

    activeTaskCanFinish.resolve();

    assert.strictEqual(await activeTask, 'active');
    await assert.rejects(
      timedOutTask,
      /Task was not started within the maximum waiting time/,
    );
    assert.strictEqual(await nextTask, 'next');
    assert.strictEqual(timedOutTaskRan, false);
    assert.strictEqual(nextTaskRan, true);
  });

  it('lets another caller wait after a previous waiting caller times out', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 1,
      maxTaskIdleTime: 10,
    });

    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });
    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    const timedOutTask = singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('timed out');
    });

    await assert.rejects(
      timedOutTask,
      /Task was not started within the maximum waiting time/,
    );

    const replacementTask = singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('replacement');
    });

    releaseActiveTask();
    assert.strictEqual(await activeTask, 'active');
    assert.strictEqual(await replacementTask, 'replacement');
  });

  it('does not start waiting work after the caller aborts', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const abortController = new AbortController();
    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });
    let queuedTaskRan = false;

    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    const queuedTask = singleTaskProcessor.enqueue(
      ({ release }) => {
        queuedTaskRan = true;
        release();
        return Promise.resolve('queued');
      },
      { abort: { signal: abortController.signal } },
    );

    abortController.abort(new Error('queued task aborted'));

    await assert.rejects(queuedTask, /queued task aborted/);

    releaseActiveTask();
    await activeTask;
    await singleTaskProcessor.waitForEndOfProcessing();

    assert.strictEqual(queuedTaskRan, false);
  });

  it('lets another caller wait after a previous waiting caller aborts', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 1,
    });
    const abortController = new AbortController();
    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });

    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      await activeTaskCanFinish;
      release();
      return 'active';
    });

    const abortedTask = singleTaskProcessor.enqueue(
      ({ release }) => {
        release();
        return Promise.resolve('aborted');
      },
      { abort: { signal: abortController.signal } },
    );

    abortController.abort(new Error('queued task aborted'));

    await assert.rejects(abortedTask, /queued task aborted/);

    const replacementTask = singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('replacement');
    });

    releaseActiveTask();
    assert.strictEqual(await activeTask, 'active');
    assert.strictEqual(await replacementTask, 'replacement');
  });

  it('keeps an acquired slot unavailable until the caller gives it back', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    let releaseSlot: () => void = () => {};
    let queuedTaskRan = false;

    const activeTask = singleTaskProcessor.enqueue(
      ({ release }) => {
        releaseSlot = release;
        return Promise.resolve('active');
      },
      { releaseMode: 'manual' },
    );
    const queuedTask = singleTaskProcessor.enqueue(({ release }) => {
      queuedTaskRan = true;
      release();
      return Promise.resolve('queued');
    });

    assert.strictEqual(await activeTask, 'active');
    assert.strictEqual(queuedTaskRan, false);

    releaseSlot();

    assert.strictEqual(await queuedTask, 'queued');
    assert.strictEqual(queuedTaskRan, true);
  });

  it('lets the next caller start after earlier work finishes', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    let queuedTaskRan = false;
    const activeTask = singleTaskProcessor.enqueue(() => {
      return Promise.resolve('active');
    });
    const queuedTask = singleTaskProcessor.enqueue(() => {
      queuedTaskRan = true;
      return Promise.resolve('queued');
    });

    assert.strictEqual(await activeTask, 'active');
    assert.strictEqual(await queuedTask, 'queued');
    assert.strictEqual(queuedTaskRan, true);
  });

  it('lets a long operation make room for the next caller early', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const activeTaskCanFinish = Promise.withResolvers<void>();

    let queuedTaskRan = false;
    const activeTask = singleTaskProcessor.enqueue(async ({ release }) => {
      release();
      release();
      await activeTaskCanFinish.promise;
      return 'active';
    });
    const queuedTask = singleTaskProcessor.enqueue(() => {
      queuedTaskRan = true;
      return Promise.resolve('queued');
    });

    assert.strictEqual(await queuedTask, 'queued');
    assert.strictEqual(queuedTaskRan, true);

    activeTaskCanFinish.resolve();
    assert.strictEqual(await activeTask, 'active');
    await singleTaskProcessor.waitForEndOfProcessing();
  });

  it('continues processing work after a task fails during setup', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    await assert.rejects(
      () =>
        singleTaskProcessor.enqueue(() => {
          throw new Error('setup failed');
        }),
      /setup failed/,
    );

    const nextTask = await singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('next task completed');
    });

    assert.strictEqual(nextTask, 'next task completed');
  });

  it('continues processing work after a running task rejects', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    await assert.rejects(
      () =>
        singleTaskProcessor.enqueue(() => {
          return Promise.reject(new Error('task failed'));
        }),
      /task failed/,
    );

    const nextTask = await singleTaskProcessor.enqueue(({ release }) => {
      release();
      return Promise.resolve('next task completed');
    });

    assert.strictEqual(nextTask, 'next task completed');
  });

  it('aborts active task context on force stop', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    const activeTask = singleTaskProcessor.enqueue(({ abort: { signal } }) => {
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new Error(String(signal.reason)),
          );
        });
      });
    });

    await singleTaskProcessor.stop({ force: true });

    await assert.rejects(activeTask, /TaskProcessor has been stopped/);
  });

  it('does not abort active task context on graceful stop', async () => {
    const singleTaskProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });

    let releaseActiveTask: () => void = () => {};
    const activeTaskCanFinish = new Promise<void>((resolve) => {
      releaseActiveTask = resolve;
    });
    let wasAborted = false;

    const activeTask = singleTaskProcessor.enqueue(
      async ({ release, abort: { signal } }) => {
        signal.addEventListener('abort', () => {
          wasAborted = true;
        });
        await activeTaskCanFinish;
        release();
        return 'active';
      },
    );

    const stopPromise = singleTaskProcessor.stop();
    releaseActiveTask();
    await stopPromise;

    assert.strictEqual(await activeTask, 'active');
    assert.strictEqual(wasAborted, false);
  });

  it('releases finished work while its group still has work waiting', async () => {
    const busyProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 1_000,
    });
    const handled: WeakRef<object>[] = [];

    const finished = Array.from({ length: 200 }, (_, index) => {
      const message = { index };
      handled.push(new WeakRef(message));

      return busyProcessor.enqueue(() => Promise.resolve(message.index), {
        taskGroupId: 'account',
      });
    });

    let unblock: () => void = () => {};
    const blocking = busyProcessor.enqueue(
      () =>
        new Promise<void>((resolve) => {
          unblock = resolve;
        }),
      { taskGroupId: 'account' },
    );
    const waiting = busyProcessor.enqueue(() => Promise.resolve(), {
      taskGroupId: 'account',
    });

    await Promise.all(finished);
    await collectGarbage();

    const retained = retainedIndexes(handled).length;

    unblock();
    await Promise.all([blocking, waiting]);

    assert.strictEqual(retained, 0, 'Finished work is still retained');
  });

  it('forgets task groups after their work finishes', async () => {
    const groupsProcessor = taskProcessor({
      maxActiveTasks: 10,
      maxQueueSize: 1_000,
    });
    const groupCount = 200;
    const groupIdLength = 100_000;
    const allGroupIdsSize = groupCount * groupIdLength;

    const heapBefore = await heapUsedAfterCollecting();

    for (let index = 0; index < groupCount; index++)
      void groupsProcessor.enqueue(() => Promise.resolve(), {
        taskGroupId: `${index}:`.padEnd(groupIdLength, '-'),
      });

    await groupsProcessor.waitForEndOfProcessing();

    const heapGrowth = (await heapUsedAfterCollecting()) - heapBefore;

    await groupsProcessor.stop();

    assert.ok(
      heapGrowth < allGroupIdsSize / 4,
      `Heap grew by ${heapGrowth} bytes after ${groupCount} finished groups`,
    );
  });

  it('stop with a close deadline returns and releases the task that did not finish', async () => {
    const closingProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const closeDeadline = 20;
    const startedIds: string[] = [];

    const enqueueNeverSettlingTask = (): WeakRef<object> => {
      const message = { id: 'never-settles' };

      void closingProcessor.enqueue(() => {
        startedIds.push(message.id);
        return new Promise<void>(() => {});
      });

      return new WeakRef(message);
    };
    const handled = enqueueNeverSettlingTask();

    const startedAt = Clock.now();
    await closingProcessor.stop({ closeDeadline });
    const stopDuration = Clock.now() - startedAt;

    await collectGarbage();

    assert.deepStrictEqual(startedIds, ['never-settles']);
    assert.ok(
      stopDuration >= closeDeadline - 1,
      `Stop returned after ${stopDuration}ms, before the ${closeDeadline}ms deadline`,
    );
    assert.strictEqual(
      retainedIndexes([handled]).length,
      0,
      'Unfinished task is still retained after stop',
    );
    await assert.rejects(
      closingProcessor.enqueue(() => Promise.resolve()),
      DumboError,
    );
  });

  it('force stop releases the task that did not finish', async () => {
    const closingProcessor = taskProcessor({
      maxActiveTasks: 1,
      maxQueueSize: 10,
    });
    const startedIds: string[] = [];

    const enqueueNeverSettlingTask = (): WeakRef<object> => {
      const message = { id: 'never-settles' };

      void closingProcessor.enqueue(() => {
        startedIds.push(message.id);
        return new Promise<void>(() => {});
      });

      return new WeakRef(message);
    };
    const handled = enqueueNeverSettlingTask();

    await closingProcessor.stop({ force: true });

    await collectGarbage();

    assert.deepStrictEqual(startedIds, ['never-settles']);
    assert.strictEqual(
      retainedIndexes([handled]).length,
      0,
      'Unfinished task is still retained after force stop',
    );
    await assert.rejects(
      closingProcessor.enqueue(() => Promise.resolve()),
      DumboError,
    );
  });
});

const blockEventLoopFor = (timeoutMs: number): void => {
  const startedAt = Clock.now();
  while (Clock.now() - startedAt < timeoutMs) {
    // Keep the event loop busy so pending timers cannot run first.
  }
};
