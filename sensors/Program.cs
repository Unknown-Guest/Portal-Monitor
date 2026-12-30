// The reading half of Portal Monitor. As a service it only reads: nothing it is sent can make it do anything.
// As a service it hands readings to the app over a local pipe; with --stdio it prints them instead.
using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;

namespace PortalMonitor
{
    static class Program
    {
        public const string PipeName = "PortalMonitorSensors";

        static int Main(string[] args)
        {
            var mode = args.Length > 0 ? args[0] : "";
            if (mode == "--stdio")
            {
                var stop = new ManualResetEvent(false);
                // The app closing our input is the signal to leave.
                new Thread(() => { while (Console.In.Read() >= 0) { } stop.Set(); }) { IsBackground = true }.Start();
                var output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false)) { AutoFlush = true };
                using (var reader = new Reader())
                {
                    do { output.WriteLine(reader.Read()); } while (!stop.WaitOne(1000));
                }
                return 0;
            }
            if (mode == "--test" && args.Length > 1) return Tests.Run(args[1]);
            if (mode == "--service") { ServiceBase.Run(new Service()); return 0; }
            Console.Error.WriteLine("Use --stdio, --service or --test");
            return 1;
        }
    }

    class Service : ServiceBase
    {
        readonly ManualResetEvent stop = new ManualResetEvent(false);
        readonly List<Client> clients = new List<Client>();
        Thread listen, send;

        public Service() { ServiceName = "PortalMonitorSensors"; CanStop = true; CanShutdown = true; }

        class Client { public NamedPipeServerStream Pipe; public volatile bool Busy; }

        protected override void OnStart(string[] args)
        {
            listen = new Thread(Listen) { IsBackground = true };
            send = new Thread(Send) { IsBackground = true };
            listen.Start();
            send.Start();
        }

        protected override void OnStop() { stop.Set(); send?.Join(5000); }
        protected override void OnShutdown() { OnStop(); }

        static NamedPipeServerStream NewPipe()
        {
            var security = new PipeSecurity();
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null), PipeAccessRights.FullControl, AccessControlType.Allow));
            // Accounts on this PC may read. Nothing can be written: the pipe only goes one way.
            // (WriteAttributes is what a client needs to open it at all from Node.)
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null), PipeAccessRights.Read | PipeAccessRights.WriteAttributes | PipeAccessRights.Synchronize, AccessControlType.Allow));
            security.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
            return new NamedPipeServerStream(Program.PipeName, PipeDirection.Out, 4, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 0, 1 << 20, security);
        }

        void Listen()
        {
            while (!stop.WaitOne(0))
            {
                try
                {
                    int count;
                    lock (clients) count = clients.Count;
                    if (count >= 4) { stop.WaitOne(1000); continue; }
                    var pipe = NewPipe();
                    var waiting = pipe.BeginWaitForConnection(null, null);
                    if (WaitHandle.WaitAny(new[] { stop, waiting.AsyncWaitHandle }) == 0) { pipe.Dispose(); return; }
                    pipe.EndWaitForConnection(waiting);
                    lock (clients) clients.Add(new Client { Pipe = pipe });
                }
                catch (Exception) { stop.WaitOne(2000); }
            }
        }

        void Send()
        {
            Reader reader = null;
            while (!stop.WaitOne(1000))
            {
                Client[] now;
                lock (clients) now = clients.ToArray();
                // Nobody watching: let go of the hardware and the traces.
                if (now.Length == 0) { reader?.Dispose(); reader = null; continue; }
                try
                {
                    if (reader == null) reader = new Reader();
                    var bytes = new UTF8Encoding(false).GetBytes(reader.Read() + "\n");
                    foreach (var client in now)
                    {
                        // A reader that has fallen behind misses a second rather than holding up the rest.
                        if (client.Busy) continue;
                        client.Busy = true;
                        var c = client;
                        try
                        {
                            c.Pipe.BeginWrite(bytes, 0, bytes.Length, r =>
                            {
                                try { c.Pipe.EndWrite(r); c.Busy = false; }
                                catch (Exception) { Drop(c); }
                            }, null);
                        }
                        catch (Exception) { Drop(c); }
                    }
                }
                catch (Exception) { reader?.Dispose(); reader = null; stop.WaitOne(3000); }
            }
            reader?.Dispose();
        }

        void Drop(Client c)
        {
            lock (clients) clients.Remove(c);
            try { c.Pipe.Dispose(); } catch (Exception) { }
        }
    }
}
