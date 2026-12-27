"""Steckwerk: Automationen aus Blöcken bauen.

Die Integration liefert die Oberfläche aus und speichert nur die Block-Anordnung.
Die Automationen selbst legt die Oberfläche über die normale
Automations-Schnittstelle von Home Assistant an.
"""

from pathlib import Path

from homeassistant.components import frontend, panel_custom
from homeassistant.components.http import StaticPathConfig
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant
from homeassistant.helpers.storage import Store
from homeassistant.helpers.typing import ConfigType
from homeassistant.helpers import config_validation as cv

from .const import (
    DOMAIN,
    PANEL_URL,
    STATIC_URL,
    STORAGE_KEY,
    STORAGE_VERSION,
    VERSION,
)
from .websocket import async_register_commands

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Einmalige Teile: Speicher, Dateien und Befehle."""
    store: Store[dict] = Store(hass, STORAGE_VERSION, STORAGE_KEY)
    hass.data[DOMAIN] = {
        "store": store,
        "projects": await store.async_load() or {},
    }
    await hass.http.async_register_static_paths(
        [StaticPathConfig(STATIC_URL, str(Path(__file__).parent / "frontend"), False)]
    )
    async_register_commands(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Menüpunkt anlegen."""
    await panel_custom.async_register_panel(
        hass,
        frontend_url_path=PANEL_URL,
        webcomponent_name="steckwerk-panel",
        sidebar_title="Steckwerk",
        sidebar_icon="mdi:puzzle",
        module_url=f"{STATIC_URL}/panel.js?v={VERSION}",
        # Eigener Rahmen: Blockly braucht ein normales Dokument für Styles und Menüs.
        embed_iframe=True,
        require_admin=True,
    )
    return True


async def async_unload_entry(hass: HomeAssistant, entry: ConfigEntry) -> bool:
    """Menüpunkt entfernen. Automationen und Blöcke bleiben erhalten."""
    frontend.async_remove_panel(hass, PANEL_URL)
    return True
