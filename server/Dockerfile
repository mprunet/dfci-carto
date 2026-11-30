# API DFCI Carto : binaire Go statique dans une image distroless, sans shell ni
# compilateur, exécuté en utilisateur non privilégié.
FROM golang:1.26-alpine AS build
WORKDIR /src
COPY go.mod ./
COPY *.go ./
RUN CGO_ENABLED=0 GOTOOLCHAIN=local go build -trimpath -buildvcs=false -ldflags="-s -w" -o /dfci-carto-api .

FROM gcr.io/distroless/static-debian12:nonroot
COPY --from=build /dfci-carto-api /dfci-carto-api
EXPOSE 8080
USER nonroot:nonroot
ENTRYPOINT ["/dfci-carto-api"]
