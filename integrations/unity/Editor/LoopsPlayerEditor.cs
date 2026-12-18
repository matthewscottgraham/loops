using System.Collections.Generic;
using System.Linq;
using UnityEditor;
using UnityEditor.UIElements;
using UnityEngine.UIElements;

namespace CrustyLoops.Editor
{
    /// <summary>The bank and the song to start with; while playing, a button for each signal and a slider for each parameter.</summary>
    [CustomEditor(typeof(LoopsPlayer))]
    sealed class LoopsPlayerEditor : UnityEditor.Editor
    {
        const string Nothing = "None";

        LoopsPlayer Player => (LoopsPlayer)target;

        public override VisualElement CreateInspectorGUI()
        {
            var root = new VisualElement();
            var bankField = new PropertyField(serializedObject.FindProperty("bank"));
            var rest = new VisualElement();
            root.Add(bankField);
            root.Add(rest);
            // While playing, the field mustn't swap the bank behind the player's back.
            bankField.SetEnabled(!EditorApplication.isPlaying);
            Fill(rest);
            root.TrackPropertyValue(serializedObject.FindProperty("bank"), _ => Fill(rest));
            return root;
        }

        void Fill(VisualElement root)
        {
            root.Clear();
            var bank = Player.Bank;
            if (!bank)
            {
                root.Add(new HelpBox("Put a .loopsbank file in Assets, then choose it here.", HelpBoxMessageType.Info));
                return;
            }
            root.Add(SongOnStart(bank));
            if (!bank.HasSounds) root.Add(new HelpBox("This bank has no sounds. Call LoadSoundFont from a script.", HelpBoxMessageType.Info));
            if (EditorApplication.isPlaying && !EditorUtility.IsPersistent(target)) root.Add(Live(bank));
        }

        VisualElement SongOnStart(LoopsBank bank)
        {
            var property = serializedObject.FindProperty("songOnStart");
            var names = new List<string> { "" };
            names.AddRange(bank.Songs.Select(s => s.Name));
            // Keep a name the bank no longer has, so it can be seen and changed.
            if (!names.Contains(property.stringValue)) names.Add(property.stringValue);
            string Show(string name) => name == "" ? Nothing : bank.Songs.Any(s => s.Name == name) ? name : $"{name} (missing)";
            var field = new PopupField<string>("Song On Start", names, property.stringValue, Show, Show) { tooltip = property.tooltip };
            field.AddToClassList(BaseField<string>.alignedFieldUssClassName);
            field.BindProperty(property);
            return field;
        }

        /// <summary>The controls for trying the music out in Play mode.</summary>
        VisualElement Live(LoopsBank bank)
        {
            var root = new VisualElement { style = { marginTop = 8 } };
            var now = new Label();
            string Now() => Player.CurrentSong == null ? "Nothing playing" : Player.CurrentSection == null ? Player.CurrentSong : $"{Player.CurrentSong}: {Player.CurrentSection}";
            now.schedule.Execute(() => now.text = Now()).Every(100);
            root.Add(now);

            var buttons = new VisualElement { style = { flexDirection = FlexDirection.Row, flexWrap = Wrap.Wrap, marginTop = 4, marginBottom = 4 } };
            foreach (var signal in bank.Signals)
                buttons.Add(new Button(() => Player.Signal(signal)) { text = signal, tooltip = "Fire this signal" });
            buttons.Add(new Button(() => Player.Stop()) { text = "Stop", tooltip = "Stop the music" });
            root.Add(buttons);

            foreach (var parameter in bank.Parameters)
            {
                var slider = new Slider(parameter.Name, 0, 1) { value = Player.GetParameter(parameter.Name), showInputField = true };
                slider.AddToClassList(BaseField<float>.alignedFieldUssClassName);
                slider.RegisterValueChangedCallback(e => Player.SetParameter(parameter.Name, e.newValue));
                // Follow the game when it sets the parameter too.
                slider.schedule.Execute(() => slider.SetValueWithoutNotify(Player.GetParameter(parameter.Name))).Every(100);
                root.Add(slider);
            }
            return root;
        }
    }
}
