package com.lailcs.service;

import com.lailcs.dto.AuthDtos.UserBrief;
import com.lailcs.dto.PolygonDtos.VersionList;
import com.lailcs.dto.PolygonDtos.VersionOut;
import com.lailcs.domain.Rows.VersionRow;
import com.lailcs.repo.VersionRepository;
import org.springframework.stereotype.Service;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * 版本时间线。
 *
 * <p>versions 表里只有"改图"的 5 种 change_type（ai_infer/create/update/delete/restore），
 * 而提交审核 / 审核通过 / 驳回**不改版本号**；又因为 versions 上有
 * UNIQUE(task_id, version)，同一版本写不进第二行，所以审核记录只能落在 reviews 表，
 * 查询时与 versions 做 UNION ALL 拼成一条时间线（契约 §4.5 的 GET /versions）。
 */
@Service
public class VersionService {

    private final VersionRepository versions;

    public VersionService(VersionRepository versions) {
        this.versions = versions;
    }

    public VersionList list(UUID taskId) {
        List<VersionOut> items = new ArrayList<>();
        for (VersionRow row : versions.listTimeline(taskId)) {
            UserBrief by = row.userId() == null ? null : new UserBrief(row.userId(), row.username());
            items.add(new VersionOut(row.version(), row.changeType(), row.changeLog(), by,
                    row.changedAt(), row.polygonCount(), row.affectedIds()));
        }
        return new VersionList(items);
    }
}
