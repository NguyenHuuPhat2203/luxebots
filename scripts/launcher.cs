// luxebots.exe: the one file of the portable Windows package (built by scripts/package.ts).
// The app is a zip inside it. The first start unpacks it to `luxebots-data\` beside the exe, the
// next ones run what is there. State is there too, so the exe and that folder are all there is.
// C# 5: the compiler is the one every Windows has. `Build.Id` comes from the script.
using System;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Text;
using System.Threading;

static class Launcher
{
    static int Main(string[] args)
    {
        try
        {
            // its own window: a path with letters of any language is shown as it is
            if (args.Length == 0) Console.OutputEncoding = Encoding.UTF8;
            int code = Run(args);
            if (code != 0 && args.Length == 0) Pause();
            return code;
        }
        catch (Exception e)
        {
            Console.Error.WriteLine("luxebots did not start: " + e.Message);
            if (args.Length == 0) Pause();
            return 1;
        }
    }

    static int Run(string[] args)
    {
        string exe = Assembly.GetExecutingAssembly().Location;
        string root = Path.Combine(Path.GetDirectoryName(exe), "luxebots-data");
        string app = Unpacked(root);

        var start = new ProcessStartInfo(Path.Combine(app, "node.exe"));
        start.UseShellExecute = false;
        start.Arguments = "\"" + Path.Combine(app, "src", "cli.ts") + "\" " + (args.Length == 0 ? "--open" : Typed());
        if (string.IsNullOrEmpty(start.EnvironmentVariables["LUXEBOTS_HOME"]))
            start.EnvironmentVariables["LUXEBOTS_HOME"] = Path.Combine(root, "home");
        // the terminal chat works in the folder it is typed in; the app has its own
        if (args.Length == 0 || args[0] != "chat") start.WorkingDirectory = root;
        if (args.Length == 0)
        {
            Console.Title = "luxebots";
            Console.WriteLine("luxebots runs while this window is open.");
        }
        // Ctrl+C reaches node too, which ends in its own time: this waits for it
        Console.CancelKeyPress += (_, e) => e.Cancel = true;
        using (var node = Process.Start(start))
        {
            node.WaitForExit();
            return node.ExitCode;
        }
    }

    /// The folder of this build's app, unpacked when it is not there yet; those of other builds are removed.
    static string Unpacked(string root)
    {
        string app = Path.Combine(root, "app-" + Build.Id);
        string ready = Path.Combine(app, "unpacked"); // written last: without it the unpacking was cut off
        if (File.Exists(ready)) return app;
        using (var one = new Mutex(false, "luxebots-unpack"))
        {
            try { one.WaitOne(); } catch (AbandonedMutexException) { } // the other one died: it is ours now
            try
            {
                if (File.Exists(ready)) return app;
                Console.Error.WriteLine("First start: unpacking to luxebots-data, this can take a minute.");
                if (Directory.Exists(app)) Directory.Delete(app, true);
                Directory.CreateDirectory(app);
                using (var packed = Assembly.GetExecutingAssembly().GetManifestResourceStream("app.zip"))
                using (var zip = new ZipArchive(packed)) zip.ExtractToDirectory(app);
                File.WriteAllText(ready, "");
                foreach (string old in Directory.GetDirectories(root, "app-*"))
                    if (old != app) Remove(old);
                return app;
            }
            finally { one.ReleaseMutex(); }
        }
    }

    /// Windows refuses to delete a running program: node.exe goes first, so a build at work stays whole.
    static void Remove(string old)
    {
        try
        {
            File.Delete(Path.Combine(old, "node.exe"));
            Directory.Delete(old, true);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }

    /// The arguments as they were typed, quotes and all.
    static string Typed()
    {
        string line = Environment.CommandLine;
        int end = line.StartsWith("\"") ? line.IndexOf('"', 1) + 1 : line.IndexOf(' ');
        return end <= 0 ? "" : line.Substring(end).TrimStart();
    }

    static void Pause()
    {
        if (Console.IsInputRedirected) return;
        Console.WriteLine("Press a key to close.");
        Console.ReadKey(true);
    }
}
