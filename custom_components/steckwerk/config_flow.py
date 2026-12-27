"""Einrichtung über die Oberfläche."""

from typing import Any

from homeassistant.config_entries import ConfigFlow, ConfigFlowResult

from .const import DOMAIN


class SteckwerkConfigFlow(ConfigFlow, domain=DOMAIN):
    """Einrichtung ohne weitere Angaben."""

    VERSION = 1

    async def async_step_user(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        """Nur bestätigen lassen."""
        if user_input is None:
            return self.async_show_form(step_id="user")
        return self.async_create_entry(title="Steckwerk", data={})
