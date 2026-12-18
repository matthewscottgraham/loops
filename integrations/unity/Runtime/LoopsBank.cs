using System;
using System.Collections.Generic;
using System.Text;
using UnityEngine;

namespace CrustyLoops
{
    /// <summary>
    /// The music for a game: songs, and the signals and parameters that change
    /// them. Export one from Crusty Loops with File → Export Bank for Games…
    /// and put the .loopsbank file in Assets.
    /// </summary>
    public sealed class LoopsBank : ScriptableObject
    {
        [Serializable]
        public struct Song
        {
            [SerializeField] internal string name;
            [SerializeField] internal string[] sections;

            public string Name => name;
            public IReadOnlyList<string> Sections => sections;
        }

        [Serializable]
        public struct Parameter
        {
            [SerializeField] internal string name;
            [SerializeField] internal float start;

            public string Name => name;
            /// <summary>The value it starts at, 0 to 1.</summary>
            public float Default => start;
        }

        [SerializeField] Song[] songs = Array.Empty<Song>();
        [SerializeField] Parameter[] parameters = Array.Empty<Parameter>();
        [SerializeField] string[] signals = Array.Empty<string>();
        [SerializeField] bool hasSounds;
        [SerializeField, HideInInspector] byte[] data = Array.Empty<byte>();

        // In the library's order, so an index here is an id there.
        public IReadOnlyList<Song> Songs => songs;
        public IReadOnlyList<Parameter> Parameters => parameters;
        public IReadOnlyList<string> Signals => signals;
        /// <summary>If not, give the player a SoundFont: see <see cref="LoopsPlayer.LoadSoundFont"/>.</summary>
        public bool HasSounds => hasSounds;
        internal byte[] Data => data;

        // Plain loops: a game may look names up every frame, so nothing here allocates.
        internal int SongId(string song)
        {
            for (int i = 0; i < songs.Length; i++)
                if (songs[i].name == song) return i;
            return -1;
        }

        internal int ParameterId(string parameter)
        {
            for (int i = 0; i < parameters.Length; i++)
                if (parameters[i].name == parameter) return i;
            return -1;
        }

        internal int SignalId(string signal) => Array.IndexOf(signals, signal);

        /// <summary>Make a bank from a .loopsbank file's bytes, such as one downloaded while the game runs.</summary>
        /// <exception cref="FormatException">It isn't a bank this package can read.</exception>
        public static LoopsBank FromBytes(byte[] bytes)
        {
            var (json, sounds) = Split(bytes);
            Content content;
            try
            {
                content = JsonUtility.FromJson<Content>(Encoding.UTF8.GetString(bytes, json.start, json.length));
            }
            catch (ArgumentException e)
            {
                throw new FormatException("This bank is damaged.", e);
            }
            var bank = CreateInstance<LoopsBank>();
            bank.songs = Array.ConvertAll(content?.songs ?? Array.Empty<SongContent>(), s => new Song { name = s.name, sections = s.sectionNames ?? Array.Empty<string>() });
            bank.parameters = Array.ConvertAll(content?.parameters ?? Array.Empty<ParameterContent>(), p => new Parameter { name = p.name, start = p.@default });
            bank.signals = Array.ConvertAll(content?.signals ?? Array.Empty<SignalContent>(), s => s.name);
            bank.hasSounds = sounds.length > 0;
            bank.data = bytes;
            return bank;
        }

        // "LOOPSBNK" · u32 version · u32 length · JSON · u32 length · SF2 (docs/V2.md §6).
        const string Magic = "LOOPSBNK";
        const uint Version = 1;

        static ((int start, int length) json, (int start, int length) sounds) Split(byte[] bytes)
        {
            if (bytes == null || bytes.Length < Magic.Length + 4 || Encoding.ASCII.GetString(bytes, 0, Magic.Length) != Magic)
                throw new FormatException("This isn't a Crusty Loops bank.");
            if (Number(bytes, Magic.Length) > Version)
                throw new FormatException("This bank was made by a newer version of Crusty Loops. Update this package.");
            var json = Part(bytes, Magic.Length + 4);
            return (json, Part(bytes, json.start + json.length));
        }

        static (int start, int length) Part(byte[] bytes, int at)
        {
            if (bytes.Length - at < 4) throw new FormatException("This bank is cut short.");
            uint length = Number(bytes, at);
            if (length > bytes.Length - at - 4) throw new FormatException("This bank is cut short.");
            return (at + 4, (int)length);
        }

        static uint Number(byte[] b, int at) => b[at] | (uint)b[at + 1] << 8 | (uint)b[at + 2] << 16 | (uint)b[at + 3] << 24;

        // The parts of the bank's JSON this package needs; the library reads the rest.
        [Serializable] sealed class Content { public SongContent[] songs; public ParameterContent[] parameters; public SignalContent[] signals; }
        [Serializable] sealed class SongContent { public string name; public string[] sectionNames; }
        [Serializable] sealed class ParameterContent { public string name; public float @default; }
        [Serializable] sealed class SignalContent { public string name; }
    }
}
