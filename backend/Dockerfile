# syntax=docker/dockerfile:1
# 构建说明（踩过的坑，勿改）：
#   1) 国内直连 Maven Central 只有 ~3 KB/s，必须走阿里云镜像；实测可用的是
#      maven.aliyun.com/repository/public，写成 mirrors.aliyun.com/repository/public 会 404。
#   2) 要切回官方源：docker build --build-arg MAVEN_MIRROR=repo.maven.apache.org
#   3) 构建上下文是**仓库根**（不是 backend/），因为 pom 里的 <resources> 要读 ../db
#      把 db/*.sql 打进 jar，DbInitializer 才能在没有 psql 的环境下自动建表。

FROM maven:3.9-eclipse-temurin-17 AS build
ARG MAVEN_MIRROR=maven.aliyun.com
WORKDIR /build
COPY backend/pom.xml ./
COPY backend/src ./src
# 仓库根的 db/ 复制到 /db，正好对应 /build/../db（pom 资源目录）
COPY db /db
RUN mkdir -p /root/.m2 && \
    if [ -n "${MAVEN_MIRROR}" ]; then \
        printf '<settings><mirrors><mirror><id>cn</id><mirrorOf>central</mirrorOf><url>https://%s/repository/public/</url></mirror></mirrors></settings>' "${MAVEN_MIRROR}" > /root/.m2/settings.xml; \
    fi && \
    mvn -B -q package -DskipTests

FROM eclipse-temurin:17-jre
WORKDIR /app
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75 -Djava.awt.headless=true"
COPY --from=build /build/target/lailcs-backend.jar /app/app.jar
RUN mkdir -p /data/uploads /data/previews /data/results /data/reports
EXPOSE 8000
# "$@" 让 compose 的 command 附加参数（如 --spring.profiles.active=worker）真正传给 java。
# 少了它，java 只看到 $0/$1，worker 会退化成再起一个 Web 进程、抢 8000 端口。
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar \"$@\"", "lailcs"]
