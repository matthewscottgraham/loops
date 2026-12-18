using System;
using System.Runtime.InteropServices;

namespace CrustyLoops
{
    /// <summary>The C library (crates/loops-runtime/include/loops.h), as it is.</summary>
    internal static class Native
    {
#if UNITY_IOS && !UNITY_EDITOR
        const string Library = "__Internal";
#else
        const string Library = "loops";
#endif

        internal enum Result { Ok = 0, BadArgument = 1, Damaged = 2, Newer = 3 }

        internal enum EventKind { SongStarted = 0, SongEnded = 1, SectionStarted = 2, Beat = 3, SignalHandled = 4 }

        [StructLayout(LayoutKind.Sequential)]
        internal struct Event
        {
            public EventKind Kind;
            public int Song, Section, Bar, Beat, Signal;
        }

        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern IntPtr loops_create(uint sampleRate);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_destroy(IntPtr runtime);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern Result loops_load_bank(IntPtr runtime, byte[] data, UIntPtr length);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern Result loops_load_soundfont(IntPtr runtime, byte[] data, UIntPtr length);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_signal(IntPtr runtime, int signal);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_set_parameter(IntPtr runtime, int parameter, float value);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_play_song(IntPtr runtime, int song, int when, float fadeSeconds);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_stop(IntPtr runtime, float fadeSeconds);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_set_paused(IntPtr runtime, int paused);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern void loops_render(IntPtr runtime, [In, Out] float[] samples, uint frames, uint channels);
        [DllImport(Library, CallingConvention = CallingConvention.Cdecl)] internal static extern uint loops_poll_events(IntPtr runtime, [Out] Event[] events, uint max);

        internal static UIntPtr Length(byte[] data) => (UIntPtr)(uint)(data?.Length ?? 0);

        /// <summary>Why loading failed, for the Console; null if it didn't.</summary>
        internal static string Problem(Result result) => result switch
        {
            Result.Ok => null,
            Result.Newer => "it was made by a newer version of Crusty Loops. Update this package.",
            Result.BadArgument => "it's empty.",
            _ => "it's damaged. Export it again.",
        };
    }
}
