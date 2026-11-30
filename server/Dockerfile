FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /dfci-carto-api .

FROM scratch
COPY --from=build /dfci-carto-api /dfci-carto-api
EXPOSE 8080
USER 65534
ENTRYPOINT ["/dfci-carto-api"]
