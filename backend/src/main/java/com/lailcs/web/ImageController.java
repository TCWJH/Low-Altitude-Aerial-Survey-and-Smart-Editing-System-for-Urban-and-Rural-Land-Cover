package com.lailcs.web;

import com.lailcs.common.TaskState;
import com.lailcs.dto.ImageDtos.ImageList;
import org.springframework.transaction.annotation.Transactional;
import com.lailcs.dto.ImageDtos.ImageOut;
import com.lailcs.dto.ImageDtos.UploadResult;
import com.lailcs.repo.UserRepository;
import com.lailcs.security.AuthPrincipal;
import com.lailcs.security.CurrentUser;
import com.lailcs.security.JwtService;
import com.lailcs.service.ImageService;
import com.lailcs.service.TaskService;
import org.springframework.core.io.FileSystemResource;
import org.springframework.core.io.Resource;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;

/** 契约 §4.3：影像上传 / 列表 / 删除 / 预览。 */
@RestController
public class ImageController {

    private final ImageService images;
    private final TaskService tasks;
    private final JwtService jwt;
    private final UserRepository users;

    public ImageController(ImageService images, TaskService tasks, JwtService jwt, UserRepository users) {
        this.images = images;
        this.tasks = tasks;
        this.jwt = jwt;
        this.users = users;
    }

    @Transactional
    @PostMapping("/api/v1/tasks/{taskId}/images")
    public ResponseEntity<UploadResult> upload(@CurrentUser AuthPrincipal principal,
                                               @PathVariable UUID taskId,
                                               @RequestParam("files") List<MultipartFile> files) throws IOException {
        TaskState.ensureAction(tasks.getForEdit(principal, taskId, true), "upload");
        return ResponseEntity.status(HttpStatus.CREATED).body(images.upload(taskId, files));
    }

    @Transactional
    @PostMapping("/api/v1/tasks/{taskId}/harmonize")
    public com.lailcs.dto.ImageDtos.HarmonizeResult harmonize(
            @CurrentUser AuthPrincipal principal,
            @PathVariable UUID taskId,
            @jakarta.validation.Valid @RequestBody com.lailcs.dto.ImageDtos.HarmonizeIn input) throws IOException {
        TaskState.ensureAction(tasks.getForEdit(principal, taskId, true), "upload");
        // 参考期也必须可见：否则可以用别人的任务做辐射基准，等于跨任务读他人影像。
        tasks.getForView(principal, input.referenceTaskId());
        return images.harmonize(taskId, input.referenceTaskId(), input.method());
    }

    @GetMapping("/api/v1/tasks/{taskId}/images")
    public ImageList list(@CurrentUser AuthPrincipal principal, @PathVariable UUID taskId) {
        tasks.getForView(principal, taskId);
        return new ImageList(images.list(taskId).stream().map(images::toImageOut).toList());
    }

    @Transactional
    @DeleteMapping("/api/v1/images/{imageId}")
    public ResponseEntity<Void> delete(@CurrentUser AuthPrincipal principal, @PathVariable UUID imageId) {
        var image = images.get(imageId);
        TaskState.ensureAction(tasks.getForEdit(principal, image.taskId(), true), "upload");
        images.delete(imageId);
        return ResponseEntity.status(HttpStatus.NO_CONTENT).build();
    }

    /**
     * 预览图。Leaflet 的 ImageOverlay 不能带自定义头，所以这里额外接受 ?token=，
     * 其余接口一律只认 Authorization（契约 §4.3）。
     *
     * <p>这个路径在 WebConfig 里被排除出拦截器（因为 &lt;img&gt; 带不了头），
     * 所以身份校验必须自己做：没有 token → 401，看不到该任务 → 404（不暴露存在性）。
     * 曾经漏掉这一步，任何人拿到 imageId 就能直接拉到别人的影像预览。
     */
    @GetMapping("/api/v1/images/{imageId}/preview")
    public ResponseEntity<Resource> preview(@PathVariable UUID imageId,
                                            @RequestParam(name = "token", required = false) String queryToken,
                                            @RequestHeader(value = "Authorization", required = false) String authorization) {
        AuthPrincipal principal = resolvePrincipal(queryToken, authorization);
        var image = images.get(imageId);
        tasks.getForView(principal, image.taskId());
        if (image.previewPath() == null) {
            throw com.lailcs.common.ApiException.notFound("预览图");
        }
        Path path = Path.of(image.previewPath());
        if (!java.nio.file.Files.exists(path)) {
            throw com.lailcs.common.ApiException.notFound("预览图");
        }
        return ResponseEntity.ok()
                .contentType(MediaType.IMAGE_PNG)
                .body(new FileSystemResource(path));
    }

    /** 先认 Authorization 头，再认 ?token=；两者都没有/无效 → 401。 */
    private AuthPrincipal resolvePrincipal(String queryToken, String authorization) {
        String token = null;
        if (authorization != null && authorization.regionMatches(true, 0, "Bearer ", 0, 7)) {
            token = authorization.substring(7).trim();
        }
        if ((token == null || token.isEmpty()) && queryToken != null && !queryToken.isBlank()) {
            token = queryToken.trim();
        }
        if (token == null || token.isEmpty()) {
            throw com.lailcs.common.ApiException.authTokenInvalid("缺少访问令牌");
        }
        io.jsonwebtoken.Claims claims = jwt.parse(token, JwtService.TYPE_ACCESS);
        UUID userId;
        try {
            userId = UUID.fromString(claims.getSubject());
        } catch (IllegalArgumentException e) {
            throw com.lailcs.common.ApiException.authTokenInvalid("令牌 subject 非法");
        }
        var user = users.findById(userId)
                .orElseThrow(() -> com.lailcs.common.ApiException.authTokenInvalid("用户不存在"));
        if (!user.active()) {
            throw com.lailcs.common.ApiException.authTokenInvalid("账号已停用");
        }
        return new AuthPrincipal(user);
    }
}
