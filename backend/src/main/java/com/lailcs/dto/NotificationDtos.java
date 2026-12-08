package com.lailcs.dto;

import java.time.OffsetDateTime;
import java.util.UUID;

/** 站内通知 DTO（[扩展] 接口，契约 §4.9）。 */
public final class NotificationDtos {

    private NotificationDtos() {
    }

    public record NotificationOut(UUID id, UUID taskId, String type, String message,
                                  boolean read, OffsetDateTime createdAt) {
    }
}
