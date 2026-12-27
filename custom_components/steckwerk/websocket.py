"""Befehle zum Speichern und Laden der Blöcke."""

from typing import Any

try:  # Neuere Home-Assistant-Versionen prüfen mit probatio
    import probatio as vol
except ImportError:
    import voluptuous as vol

from homeassistant.components import websocket_api
from homeassistant.core import HomeAssistant, callback

from .const import DOMAIN


@callback
def async_register_commands(hass: HomeAssistant) -> None:
    """Alle Befehle anmelden."""
    websocket_api.async_register_command(hass, ws_list)
    websocket_api.async_register_command(hass, ws_get)
    websocket_api.async_register_command(hass, ws_save)
    websocket_api.async_register_command(hass, ws_delete)


@websocket_api.require_admin
@websocket_api.websocket_command({vol.Required("type"): f"{DOMAIN}/list"})
@callback
def ws_list(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Projekte ohne Blockdaten auflisten."""
    connection.send_result(
        msg["id"],
        [
            {"id": pid, "name": p["name"], "published": p["config"] is not None}
            for pid, p in hass.data[DOMAIN]["projects"].items()
        ],
    )


@websocket_api.require_admin
@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/get", vol.Required("project_id"): str}
)
@callback
def ws_get(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Ein Projekt mit Blockdaten holen."""
    if (project := hass.data[DOMAIN]["projects"].get(msg["project_id"])) is None:
        connection.send_error(msg["id"], websocket_api.ERR_NOT_FOUND, "Nicht gefunden")
        return
    connection.send_result(msg["id"], project)


@websocket_api.require_admin
@websocket_api.websocket_command(
    {
        vol.Required("type"): f"{DOMAIN}/save",
        vol.Required("project_id"): vol.All(str, vol.Match(r"^[A-Za-z0-9_]{1,64}$")),
        vol.Required("name"): vol.All(str, vol.Length(min=1, max=200)),
        vol.Required("workspace"): dict,
        # Zuletzt veröffentlichte Automation; None = bisher nur Entwurf
        vol.Required("config"): vol.Any(dict, None),
    }
)
@websocket_api.async_response
async def ws_save(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Ein Projekt speichern."""
    data = hass.data[DOMAIN]
    data["projects"][msg["project_id"]] = {
        key: msg[key] for key in ("name", "workspace", "config")
    }
    await data["store"].async_save(data["projects"])
    connection.send_result(msg["id"])


@websocket_api.require_admin
@websocket_api.websocket_command(
    {vol.Required("type"): f"{DOMAIN}/delete", vol.Required("project_id"): str}
)
@websocket_api.async_response
async def ws_delete(hass: HomeAssistant, connection, msg: dict[str, Any]) -> None:
    """Ein Projekt löschen."""
    data = hass.data[DOMAIN]
    data["projects"].pop(msg["project_id"], None)
    await data["store"].async_save(data["projects"])
    connection.send_result(msg["id"])
