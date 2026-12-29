package com.mcserver.offlineprefix;

import java.util.Optional;
import java.util.UUID;
import net.skinsrestorer.api.SkinsRestorerProvider;
import net.skinsrestorer.api.property.SkinProperty;

/** Kept apart so OfflinePrefix still loads when SkinsRestorer is missing. */
final class SavedSkin {
    /**
     * The skin this player chose in game. SkinsRestorer saves it under the dotted player's id, but at
     * login it runs before the dot is added and so looks under the wrong id.
     */
    static Optional<SkinProperty> of(UUID dottedId) {
        return SkinsRestorerProvider.get().getPlayerStorage().getSkinOfPlayer(dottedId);
    }
}
