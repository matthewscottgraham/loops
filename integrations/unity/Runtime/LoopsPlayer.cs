using System;
using System.Threading;
using UnityEngine;

namespace CrustyLoops
{
    /// <summary>When a change of music happens.</summary>
    public enum LoopsWhen { Now = 0, NextBeat = 1, NextBar = 2, SectionEnd = 3 }

    /// <summary>
    /// Plays a <see cref="LoopsBank"/> through the AudioSource beside it, so
    /// its volume and mixer group apply. Tell it what happens in the game with
    /// <see cref="Signal"/> and <see cref="SetParameter"/>; the bank decides
    /// what the music does about it. Disabling it ends the music.
    /// </summary>
    [AddComponentMenu("Audio/Loops Player")]
    [RequireComponent(typeof(AudioSource))]
    [DisallowMultipleComponent]
    public sealed class LoopsPlayer : MonoBehaviour
    {
        [SerializeField] LoopsBank bank;
        [SerializeField, Tooltip("The song to play when this is enabled. Empty: wait to be told.")] string songOnStart = "";

        /// <summary>A song started (its name).</summary>
        public event Action<string> SongStarted;
        /// <summary>A song finished, was stopped, or made way for another (its name).</summary>
        public event Action<string> SongEnded;
        /// <summary>A section started, also each time it loops (the song's name, the section's).</summary>
        public event Action<string, string> SectionStarted;
        /// <summary>A beat passed (bar, beat): both count from 1.</summary>
        public event Action<int, int> Beat;
        /// <summary>A bar started, counting from 1.</summary>
        public event Action<int> Bar;
        /// <summary>The music has taken in a signal (its name). What it does may come later, on a bar line say.</summary>
        public event Action<string> SignalHandled;

        readonly Native.Event[] events = new Native.Event[64];
        AudioSource source;
        byte[] soundFont;
        float[] values = Array.Empty<float>();
        int sampleRate;
        bool paused;

        // The library's runtime. The audio thread uses it too: it says so in
        // `rendering`, and Close waits for it to finish before freeing.
        IntPtr runtime;
        int rendering;

        /// <summary>The bank. Setting it ends the music; parameters go to the new bank's defaults.</summary>
        public LoopsBank Bank
        {
            get => bank;
            set
            {
                if (bank == value) return;
                bank = value;
                values = Array.Empty<float>();
                if (isActiveAndEnabled) Open();
            }
        }

        /// <summary>The song playing, or null.</summary>
        public string CurrentSong { get; private set; }

        /// <summary>The section playing, or null.</summary>
        public string CurrentSection { get; private set; }

        /// <summary>Holds the music where it is, silent.</summary>
        public bool Paused
        {
            get => paused;
            set
            {
                paused = value;
                if (IsOpen) Native.loops_set_paused(runtime, value ? 1 : 0);
            }
        }

        /// <summary>Tell the music something happened. What it does is set up in Crusty Loops.</summary>
        public void Signal(string signal)
        {
            if (!IsOpen) return;
            int id = bank.SignalId(signal);
            if (Known(id, "signal", signal)) Native.loops_signal(runtime, id);
        }

        /// <summary>Set a parameter, 0 to 1. It glides there, so setting it every frame is fine.</summary>
        public void SetParameter(string parameter, float value)
        {
            if (!IsOpen || float.IsNaN(value)) return;
            int id = bank.ParameterId(parameter);
            if (!Known(id, "parameter", parameter)) return;
            values[id] = Mathf.Clamp01(value);
            Native.loops_set_parameter(runtime, id, values[id]);
        }

        /// <summary>The value last set with <see cref="SetParameter"/>, or where the parameter started. Signals can move it too; that isn't shown here.</summary>
        public float GetParameter(string parameter)
        {
            int id = bank ? bank.ParameterId(parameter) : -1;
            return id >= 0 && id < values.Length ? values[id] : 0;
        }

        /// <summary>Play a song from its start, crossing over from the one playing in <paramref name="fadeSeconds"/> (0: a cut).</summary>
        public void PlaySong(string song, LoopsWhen when = LoopsWhen.Now, float fadeSeconds = 0)
        {
            if (!IsOpen) return;
            int id = bank.SongId(song);
            if (Known(id, "song", song)) Native.loops_play_song(runtime, id, (int)when, fadeSeconds);
        }

        /// <summary>Fade the music out, then stop (0: stop now).</summary>
        public void Stop(float fadeSeconds = 0)
        {
            if (IsOpen) Native.loops_stop(runtime, fadeSeconds);
        }

        /// <summary>Give it an SF2 file's bytes, for banks exported without sounds. It's kept for banks set later.</summary>
        /// <returns>Whether the file could be read.</returns>
        public bool LoadSoundFont(byte[] sf2)
        {
            // Read it on a runtime of its own if this one isn't open, so a bad file is always found out.
            var on = IsOpen ? runtime : Native.loops_create(48000);
            var problem = Native.Problem(Native.loops_load_soundfont(on, sf2, Native.Length(sf2)));
            if (on != runtime) Native.loops_destroy(on);
            if (problem == null) soundFont = sf2;
            else Debug.LogError("Loops: the SoundFont can't be used.", this);
            return problem == null;
        }

        bool IsOpen => runtime != IntPtr.Zero;

        /// <summary>A name that isn't in the bank is most likely a typo, so it's worth a warning.</summary>
        bool Known(int id, string kind, string name)
        {
            if (id < 0) Debug.LogWarning($"Loops: there's no {kind} called “{name}” in {bank.name}.", this);
            return id >= 0;
        }

        void Awake() => source = GetComponent<AudioSource>();

        void OnEnable()
        {
            AudioSettings.OnAudioConfigurationChanged += AudioChanged;
            Open();
            if (!string.IsNullOrEmpty(songOnStart)) PlaySong(songOnStart);
        }

        void OnDisable()
        {
            AudioSettings.OnAudioConfigurationChanged -= AudioChanged;
            Close();
        }

        /// <summary>Headphones in or out, say. At another sample rate the music starts over, from the top of the song.</summary>
        void AudioChanged(bool deviceChanged)
        {
            if (AudioSettings.outputSampleRate == sampleRate)
            {
                source.Play();
                return;
            }
            var song = CurrentSong;
            Open();
            if (song != null) PlaySong(song);
        }

        /// <summary>Make a runtime and load the bank into it, in place of any other.</summary>
        void Open()
        {
            Close();
            if (!bank) return;
            sampleRate = AudioSettings.outputSampleRate;
            var made = Native.loops_create((uint)sampleRate);
            if (made == IntPtr.Zero)
            {
                Debug.LogError($"Loops: can't play at {sampleRate} Hz.", this);
                return;
            }
            if (soundFont != null) Native.loops_load_soundfont(made, soundFont, Native.Length(soundFont));
            var problem = Native.Problem(Native.loops_load_bank(made, bank.Data, Native.Length(bank.Data)));
            if (problem != null)
            {
                Debug.LogError($"Loops: {bank.name} can't be played: {problem}", this);
                Native.loops_destroy(made);
                return;
            }
            if (values.Length != bank.Parameters.Count)
            {
                values = new float[bank.Parameters.Count];
                for (int i = 0; i < values.Length; i++) values[i] = bank.Parameters[i].Default;
            }
            for (int i = 0; i < values.Length; i++)
                if (values[i] != bank.Parameters[i].Default) Native.loops_set_parameter(made, i, values[i]);
            if (paused) Native.loops_set_paused(made, 1);
            Interlocked.Exchange(ref runtime, made);
            source.Play();
        }

        void Close()
        {
            var old = Interlocked.Exchange(ref runtime, IntPtr.Zero);
            if (old != IntPtr.Zero)
            {
                // The audio thread may have picked it up just before; it won't again.
                var wait = new SpinWait();
                while (Volatile.Read(ref rendering) != 0) wait.SpinOnce();
                Native.loops_destroy(old);
            }
            CurrentSection = null;
            if (CurrentSong is not { } song) return;
            CurrentSong = null;
            SongEnded?.Invoke(song);
        }

        /// <summary>On the audio thread.</summary>
        void OnAudioFilterRead(float[] data, int channels)
        {
            Interlocked.Exchange(ref rendering, 1);
            var current = Volatile.Read(ref runtime);
            if (current != IntPtr.Zero) Native.loops_render(current, data, (uint)(data.Length / channels), (uint)channels);
            Interlocked.Exchange(ref rendering, 0);
        }

        void Update()
        {
            while (IsOpen)
            {
                var from = runtime;
                uint count = Native.loops_poll_events(from, events, (uint)events.Length);
                for (uint i = 0; i < count; i++)
                {
                    Raise(events[i]);
                    // A listener may have disabled this, or changed the bank: the rest are from before.
                    if (runtime != from) return;
                }
                if (count < events.Length) return;
            }
        }

        void Raise(in Native.Event e)
        {
            switch (e.Kind)
            {
                case Native.EventKind.SongStarted:
                    CurrentSong = bank.Songs[e.Song].Name;
                    CurrentSection = null;
                    SongStarted?.Invoke(CurrentSong);
                    break;
                case Native.EventKind.SongEnded:
                    CurrentSong = CurrentSection = null;
                    SongEnded?.Invoke(bank.Songs[e.Song].Name);
                    break;
                case Native.EventKind.SectionStarted:
                    var song = bank.Songs[e.Song];
                    CurrentSection = song.Sections[e.Section];
                    SectionStarted?.Invoke(song.Name, CurrentSection);
                    break;
                case Native.EventKind.Beat:
                    if (e.Beat == 1) Bar?.Invoke(e.Bar);
                    Beat?.Invoke(e.Bar, e.Beat);
                    break;
                case Native.EventKind.SignalHandled:
                    SignalHandled?.Invoke(bank.Signals[e.Signal]);
                    break;
            }
        }
    }
}
