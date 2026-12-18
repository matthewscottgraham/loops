using System;
using System.IO;
using System.Linq;
using System.Text.RegularExpressions;
using NUnit.Framework;
using UnityEditor;
using UnityEngine;
using UnityEngine.TestTools;

namespace CrustyLoops.Editor.Tests
{
    public sealed class LoopsBankTests
    {
        const string Path = "Assets/LoopsTest.loopsbank";

        static byte[] Sample => File.ReadAllBytes(System.IO.Path.GetFullPath("Packages/com.matthewscottgraham.loops/Samples~/Basic/Sample.loopsbank"));

        static LoopsBank Import(byte[] bytes)
        {
            File.WriteAllBytes(Path, bytes);
            AssetDatabase.ImportAsset(Path, ImportAssetOptions.ForceSynchronousImport);
            return AssetDatabase.LoadAssetAtPath<LoopsBank>(Path);
        }

        [TearDown]
        public void TearDown() => AssetDatabase.DeleteAsset(Path);

        [Test]
        public void ImportsNames()
        {
            var bank = Import(Sample);
            Assert.That(bank.Songs.Select(s => s.Name), Is.EqualTo(new[] { "Explore", "Battle", "Victory" }));
            Assert.That(bank.Songs[0].Sections, Is.EqualTo(new[] { "Intro", "Theme" }));
            Assert.That(bank.Signals, Is.EqualTo(new[] { "explore", "combat_start", "victory", "quiet" }));
            Assert.That(bank.Parameters[0].Name, Is.EqualTo("Danger"));
            Assert.That(bank.Parameters[0].Default, Is.EqualTo(0.3f));
            Assert.That(bank.HasSounds);
            Assert.That(bank.Data, Is.EqualTo(Sample));
        }

        [Test]
        public void RefusesWhatIsNotABank()
        {
            var good = Sample;
            var newer = (byte[])good.Clone();
            newer[8] = 99;
            StringAssert.Contains("newer", Assert.Throws<FormatException>(() => LoopsBank.FromBytes(newer)).Message);
            foreach (var bytes in new[] { null, new byte[0], new byte[50], good.Take(8).ToArray(), good.Take(14).ToArray(), good.Take(good.Length - 1).ToArray() })
                Assert.Throws<FormatException>(() => LoopsBank.FromBytes(bytes));
        }

        [Test]
        public void ImportingADamagedBankSaysSo()
        {
            var bytes = Sample;
            // Wreck the sounds, which only the library looks at.
            for (int i = bytes.Length - 1000; i < bytes.Length; i++) bytes[i] = 255;
            LogAssert.Expect(LogType.Error, new Regex("LoopsTest.loopsbank can't be played"));
            Import(bytes);
        }
    }
}
