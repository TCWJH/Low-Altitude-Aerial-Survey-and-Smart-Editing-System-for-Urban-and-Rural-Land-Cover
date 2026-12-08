package com.lailcs.web;

import com.lailcs.dto.NotificationDtos.NotificationOut;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.service.NotificationService;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.UUID;

/** [扩展] 站内通知收件箱（契约 §4.9）。所有角色可用，只能读写自己的通知。 */
@RestController
@RequestMapping("/api/v1/notifications")
public class NotificationController {

    private final NotificationService notifications;

    public NotificationController(NotificationService notifications) {
        this.notifications = notifications;
    }

    @GetMapping
    public List<NotificationOut> inbox(@CurrentUser AuthPrincipal principal) {
        return notifications.inbox(principal);
    }

    @PostMapping("/{id}/read")
    public void markRead(@CurrentUser AuthPrincipal principal, @PathVariable UUID id) {
        notifications.markRead(principal, id);
    }

    @PostMapping("/read-all")
    public void markAllRead(@CurrentUser AuthPrincipal principal) {
        notifications.markAllRead(principal);
    }
}
