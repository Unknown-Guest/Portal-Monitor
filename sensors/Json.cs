using System.Globalization;
using System.Text;

namespace PortalMonitor
{
    static class Json
    {
        public static void Text(StringBuilder b, string s)
        {
            b.Append('"');
            foreach (var c in s ?? "")
            {
                if (c == '"' || c == '\\') b.Append('\\').Append(c);
                else if (c < 32 || c == '\u2028' || c == '\u2029' || char.IsSurrogate(c)) b.Append("\\u").Append(((int)c).ToString("x4"));
                else b.Append(c);
            }
            b.Append('"');
        }

        public static void Number(StringBuilder b, double? n)
        {
            if (n == null || double.IsNaN(n.Value) || double.IsInfinity(n.Value)) b.Append("null");
            else b.Append(System.Math.Round(n.Value, 1).ToString(CultureInfo.InvariantCulture));
        }
    }
}
