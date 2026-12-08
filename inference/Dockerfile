# syntax=docker/dockerfile:1
# 推理服务镜像：与后端同一套 Maven 缓存策略（国内镜像源可切回官方）
# docker build --build-arg MAVEN_MIRROR=repo.maven.apache.org .

FROM maven:3.9-eclipse-temurin-17 AS build
ARG MAVEN_MIRROR=maven.aliyun.com
WORKDIR /build
COPY pom.xml ./
COPY src ./src
RUN mkdir -p /root/.m2 && \
    if [ -n "${MAVEN_MIRROR}" ]; then \
        printf '<settings><mirrors><mirror><id>cn</id><mirrorOf>central</mirrorOf><url>https://%s/repository/public/</url></mirror></mirrors></settings>' "${MAVEN_MIRROR}" > /root/.m2/settings.xml; \
    fi && \
    mvn -B -q package -DskipTests

FROM eclipse-temurin:17-jre
WORKDIR /app
ENV JAVA_OPTS="-XX:MaxRAMPercentage=75 -Djava.awt.headless=true"
COPY --from=build /build/target/lailcs-inference.jar /app/app.jar
EXPOSE 8001
ENTRYPOINT ["sh", "-c", "exec java $JAVA_OPTS -jar /app/app.jar"]
