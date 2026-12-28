from django.urls import path

from planner import api

urlpatterns = [
    path("api/health", api.HealthView.as_view()),
    path("api/places", api.PlacesView.as_view()),
    path("api/plan", api.PlanView.as_view()),
    path("api/road", api.RoadView.as_view()),
    path("api/heatmap", api.HeatmapView.as_view()),
]
