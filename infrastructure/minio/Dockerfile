FROM golang:1.24.8-alpine AS build
RUN apk add --no-cache curl
WORKDIR /src
RUN curl -fsSL https://codeload.github.com/minio/minio/tar.gz/9e49d5e7a648f00e26f2246f4dc28e6b07f8c84a -o source.tar.gz && tar xzf source.tar.gz --strip-components=1
RUN --mount=type=cache,target=/go/pkg/mod --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -p 2 -o /minio .
FROM alpine:3.22
COPY --from=build /minio /usr/local/bin/minio
COPY --from=build /src/LICENSE /LICENSE
RUN mkdir /data && chown 10001 /data
USER 10001
ENTRYPOINT ["minio"]
