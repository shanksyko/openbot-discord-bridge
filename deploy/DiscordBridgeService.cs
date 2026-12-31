using System;
using System.Diagnostics;
using System.ServiceProcess;
using System.Threading;

internal sealed class DiscordBridgeService : ServiceBase
{
    private const string Name = "OpenBotDiscordBridge";
    private const string WorkerTask = "OpenBotDiscordBridgeWorker";
    private const int Queued = 2;
    private const int Running = 4;
    private readonly object gate = new object();
    private dynamic task;
    private Timer monitor;
    private bool stopping;

    private DiscordBridgeService()
    {
        ServiceName = Name;
        CanShutdown = true;
    }

    private static void Main()
    {
        ServiceBase.Run(new DiscordBridgeService());
    }

    protected override void OnStart(string[] args)
    {
        lock (gate)
        {
            stopping = false;
            monitor = new Timer(WatchWorker, null, TimeSpan.Zero, TimeSpan.FromSeconds(2));
        }
    }

    private void WatchWorker(object state)
    {
        lock (gate)
        {
            if (stopping) return;
            try
            {
                if (task == null)
                {
                    dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
                    scheduler.Connect(null, null, null, null);
                    task = scheduler.GetFolder("\\").GetTask(WorkerTask);
                    if (!WorkerActive()) task.Run(null);
                    return;
                }

                if (!WorkerActive())
                {
                    Fail("Discord bridge worker exited. Task result: " + task.LastTaskResult);
                }
            }
            catch (Exception error)
            {
                Fail("Task Scheduler operation failed (HRESULT " + error.HResult.ToString("X8") + ").");
            }
        }
    }

    private bool WorkerActive()
    {
        int state = (int)task.State;
        return state == Queued || state == Running;
    }

    private void Fail(string message)
    {
        try
        {
            EventLog.WriteEntry(message, EventLogEntryType.Error);
        }
        finally
        {
            // A worker exit is unexpected even when it returns zero. Let SCM apply recovery.
            Environment.Exit(1);
        }
    }

    protected override void OnStop()
    {
        lock (gate)
        {
            stopping = true;
            if (monitor != null) monitor.Dispose();
            if (task == null || !WorkerActive()) return;

            task.Stop(0);
            DateTime deadline = DateTime.UtcNow.AddSeconds(10);
            while (WorkerActive() && DateTime.UtcNow < deadline) Thread.Sleep(200);
            if (WorkerActive()) throw new System.TimeoutException("Discord bridge worker did not stop.");
        }
    }

    protected override void OnShutdown()
    {
        OnStop();
    }
}
