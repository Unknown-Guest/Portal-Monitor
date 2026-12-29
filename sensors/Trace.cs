// Windows event tracing, which needs admin: disk and network use per app, and frames per second.
// Frames are counted from Windows' own events, so nothing is ever put inside a game.
using System;
using System.Collections.Generic;
using System.Threading;
using Microsoft.Diagnostics.Tracing;
using Microsoft.Diagnostics.Tracing.Parsers;
using Microsoft.Diagnostics.Tracing.Session;

namespace PortalMonitor
{
    class Traces : IDisposable
    {
        static readonly Guid Dxgi = new Guid("CA11C036-0102-4A2D-A6AD-F03CFED5D3C9");
        static readonly Guid D3D9 = new Guid("783ACA0A-790E-4D7F-8451-AA850511C6B9");

        public class Totals { public Dictionary<int, long> Disk = new Dictionary<int, long>(), Net = new Dictionary<int, long>(), Frames = new Dictionary<int, long>(); }

        Totals totals = new Totals();
        readonly object gate = new object();
        TraceEventSession kernel, frames;
        public bool Kernel => kernel != null;
        public bool Frames => frames != null;

        public Traces()
        {
            try
            {
                kernel = new TraceEventSession("PortalMonitorKernel");
                kernel.EnableKernelProvider(KernelTraceEventParser.Keywords.NetworkTCPIP | KernelTraceEventParser.Keywords.DiskIO |
                    KernelTraceEventParser.Keywords.DiskIOInit | KernelTraceEventParser.Keywords.Thread | KernelTraceEventParser.Keywords.Process);
                var k = kernel.Source.Kernel;
                k.TcpIpRecv += d => Add(totals.Net, d.ProcessID, d.size);
                k.TcpIpSend += d => Add(totals.Net, d.ProcessID, d.size);
                k.TcpIpRecvIPV6 += d => Add(totals.Net, d.ProcessID, d.size);
                k.TcpIpSendIPV6 += d => Add(totals.Net, d.ProcessID, d.size);
                k.UdpIpRecv += d => Add(totals.Net, d.ProcessID, d.size);
                k.UdpIpSend += d => Add(totals.Net, d.ProcessID, d.size);
                k.UdpIpRecvIPV6 += d => Add(totals.Net, d.ProcessID, d.size);
                k.UdpIpSendIPV6 += d => Add(totals.Net, d.ProcessID, d.size);
                k.DiskIORead += d => Add(totals.Disk, d.ProcessID, d.TransferSize);
                k.DiskIOWrite += d => Add(totals.Disk, d.ProcessID, d.TransferSize);
                Run(kernel);
            }
            catch (Exception) { kernel?.Dispose(); kernel = null; }
            try
            {
                frames = new TraceEventSession("PortalMonitorFrames");
                frames.EnableProvider(Dxgi, TraceEventLevel.Informational);
                frames.EnableProvider(D3D9, TraceEventLevel.Informational);
                frames.Source.AllEvents += d =>
                {
                    if ((d.ProviderGuid == Dxgi && (int)d.ID == 42) || (d.ProviderGuid == D3D9 && (int)d.ID == 1)) Add(totals.Frames, d.ProcessID, 1);
                };
                Run(frames);
            }
            catch (Exception) { frames?.Dispose(); frames = null; }
        }

        static void Run(TraceEventSession session)
        {
            new Thread(() => { try { session.Source.Process(); } catch (Exception) { } }) { IsBackground = true }.Start();
        }

        void Add(Dictionary<int, long> into, int pid, long amount)
        {
            if (pid <= 0) return;
            lock (gate)
            {
                // `into` may have been swapped out between the caller reading it and the lock; a lost event is harmless.
                into.TryGetValue(pid, out var had);
                into[pid] = had + amount;
            }
        }

        public Totals Take()
        {
            lock (gate) { var taken = totals; totals = new Totals(); return taken; }
        }

        public void Dispose() { kernel?.Dispose(); frames?.Dispose(); }
    }
}
