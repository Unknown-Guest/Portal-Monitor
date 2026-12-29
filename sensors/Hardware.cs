// Temperatures and fans, from LibreHardwareMonitor. Only ever reads; fan speeds are never set.
using System;
using System.Collections.Generic;
using System.Text;
using LibreHardwareMonitor.Hardware;
using Microsoft.Win32;

namespace PortalMonitor
{
    class Hardware : IDisposable
    {
        Computer computer;
        int ticks;

        // The optional driver someone has installed themselves. Portal Monitor neither ships nor installs it.
        public static bool DriverPresent()
        {
            using (var key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\PawnIO")) return key != null;
        }

        public Hardware()
        {
            try
            {
                computer = new Computer { IsCpuEnabled = true, IsGpuEnabled = true, IsMotherboardEnabled = true, IsControllerEnabled = true, IsStorageEnabled = true };
                computer.Open();
            }
            catch (Exception) { computer = null; }
        }

        static string Group(HardwareType type)
        {
            var name = type.ToString();
            if (name.StartsWith("Gpu")) return "gpu";
            if (name == "Cpu") return "cpu";
            if (name == "Storage") return "storage";
            return "board";
        }

        public void Write(StringBuilder b)
        {
            b.Append('[');
            if (computer != null)
            {
                var first = true;
                // Asking drives too often wakes them, so they are read twice a minute.
                var drives = ticks++ % 30 == 0;
                foreach (var hardware in computer.Hardware) Visit(b, hardware, Group(hardware.HardwareType), drives, ref first);
            }
            b.Append(']');
        }

        void Visit(StringBuilder b, IHardware hardware, string group, bool drives, ref bool first)
        {
            try { if (group != "storage" || drives) hardware.Update(); } catch (Exception) { return; }
            foreach (var sensor in hardware.Sensors)
            {
                var kind = sensor.SensorType == SensorType.Temperature ? "temp" : sensor.SensorType == SensorType.Fan ? "fan" : null;
                // A temperature of nothing at all means the sensor cannot be read, usually for want of the driver.
                if (kind == null || sensor.Value == null || (kind == "temp" && sensor.Value <= 0)) continue;
                // Some drives report their limits as if they were temperatures.
                if (sensor.Name.IndexOf("Limit", StringComparison.OrdinalIgnoreCase) >= 0 || sensor.Name.IndexOf("Warning", StringComparison.OrdinalIgnoreCase) >= 0
                    || sensor.Name.IndexOf("Critical", StringComparison.OrdinalIgnoreCase) >= 0 || sensor.Name.IndexOf("Distance", StringComparison.OrdinalIgnoreCase) >= 0) continue;
                if (!first) b.Append(',');
                first = false;
                b.Append("{\"group\":\"").Append(group).Append("\",\"kind\":\"").Append(kind).Append("\",\"device\":");
                Json.Text(b, hardware.Name);
                b.Append(",\"name\":");
                Json.Text(b, sensor.Name);
                b.Append(",\"value\":");
                Json.Number(b, sensor.Value);
                b.Append('}');
            }
            foreach (var sub in hardware.SubHardware) Visit(b, sub, group, drives, ref first);
        }

        public void Dispose() { try { computer?.Close(); } catch (Exception) { } computer = null; }
    }
}
