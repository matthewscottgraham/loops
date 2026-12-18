//! The native menus' language. The UI owns the setting (System, English or
//! Español) and sends what it resolves to with `set_language`; the menus are
//! then rebuilt. Text is written in English, and `tr` looks it up in the
//! Spanish table when Spanish is in use. Every other piece of text the app
//! shows (dialogs included) comes from the UI, already translated.

// iOS has no menu bar, so only the setting is used there.
#![cfg_attr(mobile, allow(dead_code))]

use std::sync::atomic::{AtomicBool, Ordering};

static SPANISH: AtomicBool = AtomicBool::new(false);

/// Use `language` ("en" or "es") from now on.
pub fn set(language: &str) -> Result<(), String> {
    match language {
        "en" => SPANISH.store(false, Ordering::Relaxed),
        "es" => SPANISH.store(true, Ordering::Relaxed),
        other => return Err(format!("Unknown language: {other}")),
    }
    Ok(())
}

/// True when the menus aren't in English, so the system's own items need text too.
pub fn translated() -> bool {
    SPANISH.load(Ordering::Relaxed)
}

/// English `text` in the language in use.
pub fn tr(text: &'static str) -> &'static str {
    if translated() { es(text).unwrap_or(text) } else { text }
}

/// The system's own menu items (Cut, Hide…): left to the system in English,
/// which names them in its own language; given text otherwise.
pub fn system(text: &'static str) -> Option<&'static str> {
    translated().then(|| tr(text))
}

fn es(text: &str) -> Option<&'static str> {
    Some(match text {
        // Crusty Loops
        "About Crusty Loops" => "Acerca de Crusty Loops",
        "A sketchpad for loops and song ideas." => "Un cuaderno de bocetos para loops e ideas de canciones.",
        "Sounds: GeneralUser GS by S. Christian Collins." => "Sonidos: GeneralUser GS de S. Christian Collins.",
        "Acknowledgements" => "Agradecimientos",
        "Check for Updates\u{2026}" => "Buscar actualizaciones\u{2026}",
        "Settings\u{2026}" => "Ajustes\u{2026}",
        "Choose SoundFont\u{2026}" => "Elegir SoundFont\u{2026}",
        "Use Built-in SoundFont" => "Usar el SoundFont integrado",
        "Appearance" => "Apariencia",
        "Match System" => "Como el sistema",
        "Light" => "Claro",
        "Dark" => "Oscuro",
        "Hide Crusty Loops" => "Ocultar Crusty Loops",
        "Hide Others" => "Ocultar los demás",
        "Quit Crusty Loops" => "Salir de Crusty Loops",
        // File
        "File" => "Archivo",
        "New\u{2026}" => "Nuevo\u{2026}",
        "Open\u{2026}" => "Abrir\u{2026}",
        "Open Recent" => "Abrir reciente",
        "Clear Menu" => "Borrar menú",
        "Save" => "Guardar",
        "Save As\u{2026}" => "Guardar como\u{2026}",
        "Import MIDI\u{2026}" => "Importar MIDI\u{2026}",
        "Import from Project\u{2026}" => "Importar de un proyecto\u{2026}",
        "Export MIDI\u{2026}" => "Exportar MIDI\u{2026}",
        "Export Selected Loop as MIDI\u{2026}" => "Exportar el loop seleccionado como MIDI\u{2026}",
        "Export Loop Region as MIDI\u{2026}" => "Exportar la región de bucle como MIDI\u{2026}",
        "Export Audio\u{2026}" => "Exportar audio\u{2026}",
        "Export Selected Loop as Audio\u{2026}" => "Exportar el loop seleccionado como audio\u{2026}",
        "Export Loop Region as Audio\u{2026}" => "Exportar la región de bucle como audio\u{2026}",
        "Export Bank for Games\u{2026}" => "Exportar banco para juegos\u{2026}",
        "Export as Single File\u{2026}" => "Exportar como un solo archivo\u{2026}",
        // Song
        "Song" => "Canción",
        "New Song" => "Nueva canción",
        "Duplicate Song" => "Duplicar canción",
        "Rename Song\u{2026}" => "Renombrar canción\u{2026}",
        "Next Song" => "Canción siguiente",
        "Previous Song" => "Canción anterior",
        "Import from Another Song\u{2026}" => "Importar de otra canción\u{2026}",
        "Delete Song\u{2026}" => "Eliminar canción\u{2026}",
        // Edit
        "Edit" => "Edición",
        "Undo" => "Deshacer",
        "Redo" => "Rehacer",
        "Cut" => "Cortar",
        "Copy" => "Copiar",
        "Paste" => "Pegar",
        "Select All" => "Seleccionar todo",
        // Clip
        "Clip" => "Clip",
        "Duplicate" => "Duplicar",
        "Split at Playhead" => "Dividir en el cursor",
        "Make Unique" => "Hacer único",
        "Extract Loop from Loop Region" => "Extraer loop de la región de bucle",
        // Window
        "Window" => "Ventana",
        "Collapse or Expand Track Headers" => "Contraer o expandir las cabeceras de pista",
        "Minimize" => "Minimizar",
        "Enter Full Screen" => "Pantalla completa",
        "Close Window" => "Cerrar ventana",
        // Help
        "Help" => "Ayuda",
        "Getting Started" => "Primeros pasos",
        "Keyboard Shortcuts" => "Atajos de teclado",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every `tr("…")` and `system("…")` in the menu code has Spanish.
    #[test]
    fn every_menu_label_has_spanish() {
        let source = include_str!("lib.rs");
        let mut missing = Vec::new();
        let mut count = 0;
        for call in ["tr(\"", "system(\""] {
            for (at, _) in source.match_indices(call) {
                let rest = &source[at + call.len()..];
                let text = &rest[..rest.find('"').expect("closing quote")];
                let text = text.replace("\\u{2026}", "\u{2026}");
                count += 1;
                if es(&text).is_none() {
                    missing.push(text);
                }
            }
        }
        assert!(count > 50, "only {count} labels found");
        assert!(missing.is_empty(), "no Spanish for {missing:?}");
    }

    #[test]
    fn follows_the_setting() {
        set("es").unwrap();
        assert_eq!(tr("File"), "Archivo");
        assert_eq!(system("Cut"), Some("Cortar"));
        assert!(set("fr").is_err());
        set("en").unwrap();
        assert_eq!(tr("File"), "File");
        assert_eq!(system("Cut"), None);
    }
}
