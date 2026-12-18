using UnityEngine;
using UnityEngine.Rendering;

namespace CrustyLoops.Samples
{
    /// <summary>
    /// A button for each signal in the bank, a slider for each parameter, and
    /// a cube that jumps on every beat, higher on the first of a bar.
    /// </summary>
    public sealed class LoopsSample : MonoBehaviour
    {
        [SerializeField] LoopsPlayer player;
        [SerializeField] Transform cube;

        float jump;
        GUIStyle panel;

        // The scene's cube uses the built-in material, which URP and HDRP can't
        // draw; under those it takes the pipeline's own default instead.
        void Awake()
        {
            var renderer = cube.GetComponent<Renderer>();
            var pipeline = GraphicsSettings.currentRenderPipeline;
            if (pipeline != null && pipeline.defaultMaterial != null) renderer.sharedMaterial = pipeline.defaultMaterial;
            renderer.material.color = new Color(0.89f, 0.70f, 0.24f);
        }

        void OnEnable() => player.Beat += OnBeat;

        void OnDisable() => player.Beat -= OnBeat;

        void OnBeat(int bar, int beat) => jump = beat == 1 ? 1f : 0.5f;

        void Update()
        {
            jump = Mathf.MoveTowards(jump, 0, Time.deltaTime * 3);
            cube.localPosition = Vector3.up * jump;
        }

        void OnGUI()
        {
            // The same size on a phone as on a desktop screen.
            float scale = Mathf.Max(1, Screen.height / 480f);
            GUI.matrix = Matrix4x4.Scale(new Vector3(scale, scale, 1));
            GUILayout.BeginArea(new Rect(16, 16, 220, 440));
            // On a dark panel, so the text reads against any sky.
            panel ??= new GUIStyle(GUI.skin.box) { normal = { background = Fill(new Color(0, 0, 0, 0.6f)) } };
            GUILayout.BeginVertical(panel);
            GUILayout.Label(player.CurrentSong == null ? "Nothing playing" : $"{player.CurrentSong}: {player.CurrentSection}");
            foreach (var signal in player.Bank.Signals)
                if (GUILayout.Button(signal, GUILayout.Height(40))) player.Signal(signal);
            foreach (var parameter in player.Bank.Parameters)
            {
                float value = player.GetParameter(parameter.Name);
                GUILayout.Label(parameter.Name);
                float moved = GUILayout.HorizontalSlider(value, 0, 1, GUILayout.Height(24));
                if (!Mathf.Approximately(moved, value)) player.SetParameter(parameter.Name, moved);
            }
            GUILayout.EndVertical();
            GUILayout.EndArea();
        }

        static Texture2D Fill(Color color)
        {
            var texture = new Texture2D(1, 1);
            texture.SetPixel(0, 0, color);
            texture.Apply();
            return texture;
        }
    }
}
