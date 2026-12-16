namespace Extras
{
#if NET8_0
    public class Modern { public int Count { get; } public void Go() { Helper.Run(); } }
#else
    public class Legacy { public void Go() { } }
#endif
    public static class Helper { public static void Run() { } }
}
