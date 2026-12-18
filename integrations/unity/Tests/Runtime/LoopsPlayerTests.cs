using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Text.RegularExpressions;
using NUnit.Framework;
using UnityEngine;
using UnityEngine.Profiling;
using UnityEngine.TestTools;

namespace CrustyLoops.Tests
{
    /// <summary>The player in a running scene. They run in the Editor, as they read the sample's bank from the package.</summary>
    public sealed class LoopsPlayerTests
    {
        readonly List<string> log = new();
        readonly float[] window = new float[1024];
        GameObject listener;
        LoopsPlayer player;

        [SetUp]
        public void SetUp()
        {
            log.Clear();
            listener = new GameObject("Listener", typeof(AudioListener));
            var holder = new GameObject("Player");
            holder.SetActive(false);
            player = holder.AddComponent<LoopsPlayer>();
            player.Bank = LoopsBank.FromBytes(File.ReadAllBytes(Path.GetFullPath("Packages/com.matthewscottgraham.loops/Samples~/Basic/Sample.loopsbank")));
            player.SongStarted += s => log.Add("start " + s);
            player.SongEnded += s => log.Add("end " + s);
            player.SectionStarted += (s, n) => log.Add($"section {s}/{n}");
            player.Bar += b => log.Add("bar " + b);
            player.SignalHandled += s => log.Add("signal " + s);
            holder.SetActive(true);
        }

        [TearDown]
        public void TearDown()
        {
            Object.Destroy(player.gameObject);
            Object.Destroy(listener);
        }

        /// <summary>The loudest sample that comes out over a while.</summary>
        IEnumerator Listen(float seconds, System.Action<float> heard)
        {
            float most = 0;
            for (float end = Time.realtimeSinceStartup + seconds; Time.realtimeSinceStartup < end;)
            {
                yield return null;
                AudioListener.GetOutputData(window, 0);
                foreach (float s in window) most = Mathf.Max(most, Mathf.Abs(s));
            }
            heard(most);
        }

        [UnityTest]
        public IEnumerator SignalsPlayMusicAndReportBack()
        {
            float loudest = 0;
            // Let the end of the test before go by.
            yield return Listen(0.3f, _ => { });
            yield return Listen(0.3f, v => loudest = v);
            Assert.That(loudest, Is.Zero, "sound before anything was asked for");
            player.Signal("explore");
            yield return Listen(1, v => loudest = v);
            Assert.That(loudest, Is.GreaterThan(0.01f));
            Assert.That(log, Is.EqualTo(new[] { "signal explore", "start Explore", "section Explore/Intro", "bar 1" }));
            Assert.That(player.CurrentSong, Is.EqualTo("Explore"));
            Assert.That(player.CurrentSection, Is.EqualTo("Intro"));
            log.Clear();
            player.PlaySong("Battle");
            yield return Listen(0.5f, v => loudest = v);
            Assert.That(log, Is.EqualTo(new[] { "end Explore", "start Battle", "section Battle/Fight", "bar 1" }));
            log.Clear();
            player.enabled = false;
            Assert.That(log, Is.EqualTo(new[] { "end Battle" }));
            Assert.That(player.CurrentSong, Is.Null);
        }

        [UnityTest]
        public IEnumerator PausingAndTheVolumeApply()
        {
            var source = player.GetComponent<AudioSource>();
            float full = 0, quiet = 0, silent = 1, back = 0;
            player.PlaySong("Battle");
            yield return Listen(1, v => full = v);
            source.volume = 0.1f;
            yield return Listen(0.2f, _ => { });
            yield return Listen(1, v => quiet = v);
            Assert.That(quiet, Is.GreaterThan(0).And.LessThan(full * 0.5f), "the AudioSource's volume");
            source.volume = 1;
            player.Paused = true;
            yield return Listen(0.3f, _ => { });
            yield return Listen(0.3f, v => silent = v);
            Assert.That(silent, Is.LessThan(1e-4f), "paused");
            player.Paused = false;
            yield return Listen(0.5f, v => back = v);
            Assert.That(back, Is.GreaterThan(0.01f), "carrying on");
        }

        [UnityTest]
        public IEnumerator ParametersAreKept()
        {
            Assert.That(player.GetParameter("Danger"), Is.EqualTo(0.3f));
            player.SetParameter("Danger", 5);
            Assert.That(player.GetParameter("Danger"), Is.EqualTo(1));
            player.enabled = false;
            player.enabled = true;
            Assert.That(player.GetParameter("Danger"), Is.EqualTo(1));
            yield return null;
        }

        [Test]
        public void UnknownNamesAreReported()
        {
            LogAssert.Expect(LogType.Warning, new Regex("no signal called “combat_strat”"));
            player.Signal("combat_strat");
            LogAssert.Expect(LogType.Warning, new Regex("no parameter called “danger”"));
            player.SetParameter("danger", 1);
            LogAssert.Expect(LogType.Error, new Regex("SoundFont can't be used"));
            Assert.That(player.LoadSoundFont(new byte[100]), Is.False);
        }

        /// <summary>Switching it on and off while the audio thread is busy with it.</summary>
        [UnityTest]
        public IEnumerator ClosingIsSafeWhilePlaying()
        {
            for (int i = 0; i < 40; i++)
            {
                player.PlaySong("Battle");
                yield return new WaitForSecondsRealtime(0.01f + i % 5 * 0.003f);
                player.enabled = false;
                player.enabled = true;
            }
        }

        /// <summary>Games may set one every frame.</summary>
        [Test]
        public void SettingAParameterAllocatesNothing()
        {
            object kept = null;
            Assert.That(Allocations(() => kept = new byte[100]), Is.GreaterThan(0), "the counter doesn't count");
            Assert.That(Allocations(() => player.SetParameter("Danger", 0.6f)), Is.Zero);
            Assert.That(kept, Is.Not.Null);
        }

        static int Allocations(System.Action call)
        {
            // Once before counting: compiling it on its first call allocates.
            call();
            var recorder = Recorder.Get("GC.Alloc");
            recorder.FilterToCurrentThread();
            // Off and on again starts it from zero.
            recorder.enabled = false;
            recorder.enabled = true;
            call();
            recorder.enabled = false;
            return recorder.sampleBlockCount;
        }
    }
}
