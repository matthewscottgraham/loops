using System;
using System.IO;
using UnityEditor.AssetImporters;
using UnityEngine;

namespace CrustyLoops.Editor
{
    /// <summary>Turns a .loopsbank file in Assets into a <see cref="LoopsBank"/>.</summary>
    [ScriptedImporter(1, "loopsbank")]
    sealed class LoopsBankImporter : ScriptedImporter
    {
        public override void OnImportAsset(AssetImportContext ctx)
        {
            try
            {
                var bytes = File.ReadAllBytes(ctx.assetPath);
                var bank = LoopsBank.FromBytes(bytes);
                ctx.AddObjectToAsset("bank", bank);
                ctx.SetMainObject(bank);
                if (Check(bytes) is { } problem) ctx.LogImportError($"{Path.GetFileName(ctx.assetPath)} can't be played: {problem}", bank);
            }
            catch (FormatException e)
            {
                ctx.LogImportError($"{Path.GetFileName(ctx.assetPath)}: {e.Message}");
            }
        }

        /// <summary>Have the library read it, so a damaged bank shows up now and not in the game.</summary>
        static string Check(byte[] bytes)
        {
            try
            {
                var runtime = Native.loops_create(48000);
                var problem = Native.Problem(Native.loops_load_bank(runtime, bytes, Native.Length(bytes)));
                Native.loops_destroy(runtime);
                return problem;
            }
            catch (DllNotFoundException)
            {
                // An Editor the library isn't built for (Linux): the game may still be able to play it.
                return null;
            }
        }
    }
}
